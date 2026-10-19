import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import 'models.dart';
import 'repository.dart';
import 'widgets.dart';

class AppNotice {
  const AppNotice(this.message, this.type);

  final String message;
  final NoticeType type;
}

class ZenomController extends ChangeNotifier {
  ZenomController({required this.repository, required this.configured}) {
    _session = repository.client.auth.currentSession;
    sessionLoading = configured;
  }

  final ZenomRepository repository;
  final bool configured;

  Session? _session;
  StreamSubscription<AuthState>? _authSubscription;
  WorkspaceData workspace = const WorkspaceData.empty();
  StorageStatus? storageStatus;
  bool sessionLoading = false;
  bool workspaceLoading = false;
  bool storageLoading = false;
  bool busy = false;
  String? workspaceError;
  String? storageError;
  String selectedCaseId = '';
  AppNotice? notice;

  Session? get session => _session;
  bool get canOperate => configured && _session != null;
  CaseRecord? get selectedCase {
    for (final item in workspace.cases) {
      if (item.id == selectedCaseId) return item;
    }
    return workspace.cases.isEmpty ? null : workspace.cases.first;
  }

  String get effectiveCaseId => selectedCase?.id ?? '';

  Future<void> initialize() async {
    if (!configured) {
      sessionLoading = false;
      notifyListeners();
      return;
    }
    _authSubscription =
        repository.client.auth.onAuthStateChange.listen((state) {
      _setSession(state.session);
    });
    // Supabase Flutter restores a persisted session during client initialization;
    // currentSession is the restored value and avoids inventing a local session.
    _setSession(repository.client.auth.currentSession, load: true);
  }

  void _setSession(Session? next, {bool load = true}) {
    final changed = _session?.accessToken != next?.accessToken ||
        _session?.user.id != next?.user.id;
    _session = next;
    sessionLoading = false;
    if (!changed && !(next != null && workspace.cases.isEmpty)) {
      notifyListeners();
      return;
    }
    if (next == null) {
      workspace = const WorkspaceData.empty();
      storageStatus = null;
      workspaceError = null;
      storageError = null;
      selectedCaseId = '';
      workspaceLoading = false;
      storageLoading = false;
      notifyListeners();
      return;
    }
    notifyListeners();
    if (load) unawaited(refreshAll());
  }

  Future<void> disposeController() async {
    await _authSubscription?.cancel();
    _authSubscription = null;
    dispose();
  }

  Future<void> signInWithMagicLink(String email) async {
    if (!configured) {
      setNotice(
          'Supabase is not configured. Add the public runtime values documented in mobile/README.md.',
          NoticeType.warning);
      return;
    }
    try {
      await repository.client.auth.signInWithOtp(
        email: email.trim(),
        emailRedirectTo: 'zenom://auth/callback',
      );
      setNotice(
          'Check your email for the sign-in link. No password is collected here.',
          NoticeType.success);
    } catch (error) {
      setNotice(
          _message(error, 'Magic-link sign in failed.'), NoticeType.error);
    }
  }

  Future<void> signOut() async {
    try {
      await repository.client.auth.signOut();
      _setSession(null, load: false);
    } catch (error) {
      setNotice(_message(error, 'Sign out failed.'), NoticeType.error);
    }
  }

  Future<void> refreshAll() async {
    if (!canOperate) return;
    await Future.wait<void>(
        <Future<void>>[refreshWorkspace(), refreshStorageStatus()]);
  }

  Future<void> refreshWorkspace() async {
    if (!canOperate) return;
    workspaceLoading = true;
    workspaceError = null;
    notifyListeners();
    try {
      workspace = await repository.loadWorkspace();
      if (workspace.cases.any((item) => item.id == selectedCaseId)) {
        // Keep the user's current case.
      } else if (workspace.cases.isNotEmpty) {
        selectedCaseId = workspace.cases.first.id;
      } else {
        selectedCaseId = '';
      }
    } catch (error) {
      workspaceError = _message(error, 'Workspace data could not be loaded.');
    } finally {
      workspaceLoading = false;
      notifyListeners();
    }
  }

  Future<void> refreshStorageStatus() async {
    if (!canOperate) return;
    storageLoading = true;
    storageError = null;
    notifyListeners();
    try {
      storageStatus = await repository.getStorageStatus();
    } catch (error) {
      storageStatus = null;
      storageError = _message(error, 'Storage status could not be checked.');
    } finally {
      storageLoading = false;
      notifyListeners();
    }
  }

  void selectCase(String? caseId) {
    if (caseId == null || caseId.isEmpty) return;
    selectedCaseId = caseId;
    notifyListeners();
  }

  Future<bool> createCase(
      {required String title, String description = ''}) async {
    return _runMutation(() async {
      final created = await repository.createCase(
          title: title.trim(), description: description.trim());
      selectedCaseId = created.id;
    }, 'Case created. Add incident information or preserve an original when you are ready.');
  }

  Future<bool> createIncident({
    required String title,
    required String description,
    DateTime? occurredAt,
  }) async {
    if (effectiveCaseId.isEmpty) {
      setNotice('Select a case before adding an incident.', NoticeType.warning);
      return false;
    }
    return _runMutation(
      () => repository.createIncident(
        caseId: effectiveCaseId,
        title: title.trim(),
        description: description.trim(),
        occurredAt: occurredAt,
      ),
      'Incident saved as a user-created record.',
    );
  }

  Future<bool> createTimelineEvent({
    String? incidentId,
    required String label,
    DateTime? happenedAt,
    required String certainty,
  }) async {
    if (effectiveCaseId.isEmpty) {
      setNotice(
          'Select a case before adding a timeline event.', NoticeType.warning);
      return false;
    }
    return _runMutation(
      () => repository.createTimelineEvent(
        caseId: effectiveCaseId,
        incidentId: incidentId,
        label: label.trim(),
        happenedAt: happenedAt,
        certainty: certainty,
      ),
      'Timeline event saved with its certainty state.',
    );
  }

  Future<bool> uploadEvidence({
    required String filename,
    required List<int> bytes,
    String? incidentId,
    required bool externalProcessingConsent,
  }) async {
    if (effectiveCaseId.isEmpty) {
      setNotice('Create or select a case before adding evidence.',
          NoticeType.warning);
      return false;
    }
    busy = true;
    notice = null;
    notifyListeners();
    try {
      final result = await repository.uploadEvidence(
        caseId: effectiveCaseId,
        incidentId: incidentId,
        filename: filename,
        bytes: bytes,
        externalProcessingConsent: externalProcessingConsent,
      );
      await refreshWorkspace();
      final status = result.status;
      if (status == 'reconciliation_required') {
        setNotice(
            result.message ??
                'Evidence needs reconciliation before it can be called stored and verified.',
            NoticeType.warning);
      } else {
        setNotice(result.message ?? 'Evidence was uploaded and verified.',
            NoticeType.success);
      }
      return true;
    } catch (error) {
      setNotice(_message(error, 'Evidence upload failed.'), NoticeType.error);
      return false;
    } finally {
      busy = false;
      notifyListeners();
    }
  }

  Future<DownloadedEvidence?> downloadEvidence(EvidenceRecord evidence) async {
    busy = true;
    notice = null;
    notifyListeners();
    try {
      final result = await repository.downloadEvidence(evidence.evidenceId);
      setNotice('The original was retrieved after byte-level verification.',
          NoticeType.success);
      return result;
    } catch (error) {
      setNotice(
          _message(error, 'Evidence retrieval failed.'), NoticeType.error);
      return null;
    } finally {
      busy = false;
      notifyListeners();
    }
  }

  Future<bool> deleteEvidence(EvidenceRecord evidence) async {
    return _runMutation(
      () => repository.deleteEvidence(evidence.evidenceId),
      'Provider absence and canonical deletion state were verified.',
    );
  }

  Future<void> reconcileEvidence(EvidenceRecord evidence) async {
    busy = true;
    notice = null;
    notifyListeners();
    try {
      final result = await repository.reconcileEvidence(evidence.evidenceId);
      await refreshWorkspace();
      final status = result.status;
      final message = switch (status) {
        'consistent' => 'Provider bytes and canonical metadata are consistent.',
        'repaired' =>
          'The provider object was verified and the canonical record was repaired.',
        'missing' =>
          'The provider object is missing; the record remains flagged for review.',
        'mismatch' =>
          'The provider object bytes do not match the canonical hash or size.',
        _ => 'The provider could not be verified; the record remains flagged.',
      };
      setNotice(
          message,
          status == 'consistent' || status == 'repaired'
              ? NoticeType.success
              : NoticeType.warning);
    } catch (error) {
      setNotice(
          _message(error, 'Evidence reconciliation failed.'), NoticeType.error);
    } finally {
      busy = false;
      notifyListeners();
    }
  }

  Future<DriveAuthorization?> startDriveAuthorization(String provider) async {
    busy = true;
    notice = null;
    notifyListeners();
    try {
      final authorization = await repository.startDriveAuthorization(provider);
      setNotice(
          'Authorization opened in the external browser. Refresh status after the callback completes.',
          NoticeType.success);
      return authorization;
    } catch (error) {
      setNotice(
          _message(error, 'Google Drive authorization could not be started.'),
          NoticeType.error);
      return null;
    } finally {
      busy = false;
      notifyListeners();
    }
  }

  Future<void> disconnectDrive(String provider) async {
    busy = true;
    notice = null;
    notifyListeners();
    try {
      await repository.disconnectDrive(provider);
      await refreshStorageStatus();
      setNotice('Central Google Drive authorization was disconnected.',
          NoticeType.success);
    } catch (error) {
      setNotice(
          _message(
              error, 'Google Drive authorization could not be disconnected.'),
          NoticeType.error);
    } finally {
      busy = false;
      notifyListeners();
    }
  }

  void setNotice(String message, NoticeType type) {
    notice = AppNotice(message, type);
    notifyListeners();
  }

  Future<bool> _runMutation<T>(
      Future<T> Function() operation, String successMessage) async {
    if (!canOperate) {
      setNotice('Sign in to load or change your protected case records.',
          NoticeType.warning);
      return false;
    }
    busy = true;
    notice = null;
    notifyListeners();
    try {
      await operation();
      await refreshWorkspace();
      setNotice(successMessage, NoticeType.success);
      return true;
    } catch (error) {
      setNotice(
          _message(error, 'The protected operation failed.'), NoticeType.error);
      return false;
    } finally {
      busy = false;
      notifyListeners();
    }
  }

  String _message(Object error, String fallback) {
    if (error is ZenomRepositoryException) return error.message;
    final text =
        error.toString().replaceFirst(RegExp(r'^Exception:\s*'), '').trim();
    return text.isEmpty ? fallback : text;
  }

  @override
  void dispose() {
    final subscription = _authSubscription;
    if (subscription != null) unawaited(subscription.cancel());
    super.dispose();
  }
}
