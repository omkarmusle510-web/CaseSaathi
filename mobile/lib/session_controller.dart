import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';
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
  SecurityStatus? securityStatus;
  bool sessionLoading = false;
  bool workspaceLoading = false;
  bool storageLoading = false;
  bool securityLoading = false;
  bool securityBusy = false;
  bool unlocked = false;
  bool busy = false;
  String? workspaceError;
  String? storageError;
  String? securityError;
  String selectedCaseId = '';
  AppNotice? notice;

  Session? get session => _session;
  bool get canOperate => configured && _session != null && unlocked && securityStatus?.setupComplete == true;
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
    if (!changed && !(next != null && securityStatus == null)) {
      notifyListeners();
      return;
    }
    if (next == null) {
      unawaited(repository.lockApp());
      workspace = const WorkspaceData.empty();
      storageStatus = null;
      securityStatus = null;
      workspaceError = null;
      storageError = null;
      securityError = null;
      selectedCaseId = '';
      workspaceLoading = false;
      storageLoading = false;
      securityLoading = false;
      securityBusy = false;
      unlocked = false;
      notifyListeners();
      return;
    }
    workspace = const WorkspaceData.empty();
    storageStatus = null;
    securityStatus = null;
    workspaceError = null;
    storageError = null;
    securityError = null;
    selectedCaseId = '';
    unlocked = false;
    repository.clearAppUnlockToken();
    notifyListeners();
    if (load) unawaited(refreshSecurity());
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

  Future<void> refreshSecurity() async {
    if (_session == null || !configured) return;
    securityLoading = true;
    securityError = null;
    notifyListeners();
    try {
      securityStatus = await repository.getSecurityStatus();
      if (securityStatus?.setupComplete != true) {
        unlocked = false;
        workspace = const WorkspaceData.empty();
        storageStatus = null;
      }
    } catch (error) {
      securityStatus = null;
      securityError = _message(error, 'Security setup could not be checked.');
      unlocked = false;
      workspace = const WorkspaceData.empty();
      storageStatus = null;
    } finally {
      securityLoading = false;
      notifyListeners();
    }
  }

  Future<bool> setupAppPin({required String pin, required String confirmation, required bool locationConsent}) async {
    securityBusy = true;
    securityError = null;
    notifyListeners();
    try {
      securityStatus = await repository.setupAppPin(pin: pin, confirmation: confirmation, locationConsent: locationConsent);
      unlocked = false;
      setNotice('The app PIN was saved. Invite and verify at least one trusted contact before opening the workspace.', NoticeType.success);
      return true;
    } catch (error) {
      securityError = _message(error, 'The app PIN could not be saved.');
      setNotice(securityError!, NoticeType.error);
      return false;
    } finally {
      securityBusy = false;
      notifyListeners();
    }
  }

  Future<JsonMap?> inviteTrustedContact({required String name, required String relationship, required String phone}) async {
    securityBusy = true;
    notice = null;
    notifyListeners();
    try {
      final result = await repository.inviteTrustedContact(name: name.trim(), relationship: relationship.trim(), phone: phone.trim());
      await refreshSecurity();
      final delivery = mapValue(result['delivery']);
      final status = stringValue(delivery['status']);
      setNotice(
        status == 'sent' ? 'Invitation sent. The workspace opens after the contact accepts and verifies their phone.' : 'The invitation was recorded, but SMS delivery is not confirmed.',
        status == 'sent' ? NoticeType.success : NoticeType.warning,
      );
      return result;
    } catch (error) {
      setNotice(_message(error, 'The trusted contact invitation failed.'), NoticeType.error);
      return null;
    } finally {
      securityBusy = false;
      notifyListeners();
    }
  }

  Future<void> revokeTrustedContact(String contactId) async {
    securityBusy = true;
    notice = null;
    notifyListeners();
    try {
      securityStatus = await repository.revokeTrustedContact(contactId);
      if (securityStatus?.setupComplete != true) lock();
      setNotice('The trusted contact was revoked.', NoticeType.success);
    } catch (error) {
      setNotice(_message(error, 'The trusted contact could not be revoked.'), NoticeType.error);
    } finally {
      securityBusy = false;
      notifyListeners();
    }
  }

  Future<void> setLocationConsent(bool enabled) async {
    securityBusy = true;
    notice = null;
    notifyListeners();
    try {
      securityStatus = await repository.setLocationConsent(enabled);
      setNotice(enabled ? 'One-time emergency location consent enabled.' : 'One-time emergency location consent disabled.', NoticeType.success);
    } catch (error) {
      setNotice(_message(error, 'Location consent could not be saved.'), NoticeType.error);
    } finally {
      securityBusy = false;
      notifyListeners();
    }
  }

  Future<bool> unlockWithPin(String pin) async {
    securityBusy = true;
    securityError = null;
    notice = null;
    notifyListeners();
    try {
      final result = await repository.verifyAppPin(pin);
      if (result.succeeded) {
        final unlockToken = result.appUnlockToken;
        if (unlockToken == null || unlockToken.isEmpty) {
          securityError = 'App unlock could not be issued.';
          return false;
        }
        repository.setAppUnlockToken(unlockToken);
        unlocked = true;
        await refreshAll();
        return true;
      }
      if (result.eventId != null) {
        unawaited(_captureEmergencyLocation(result.eventId!));
      }
      securityError = 'PIN could not be verified.';
      return false;
    } catch (error) {
      securityError = _message(error, 'PIN verification is unavailable.');
      return false;
    } finally {
      securityBusy = false;
      notifyListeners();
    }
  }

  Future<void> _captureEmergencyLocation(String eventId) async {
    if (securityStatus?.locationConsent != true) {
      await repository.updateEmergencyLocation(eventId: eventId, status: 'permission_denied').catchError((_) => <String, dynamic>{});
      return;
    }
    try {
      if (!await Geolocator.isLocationServiceEnabled()) {
        await repository.updateEmergencyLocation(eventId: eventId, status: 'unavailable');
        return;
      }
      var permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied) permission = await Geolocator.requestPermission();
      if (permission == LocationPermission.denied || permission == LocationPermission.deniedForever || permission == LocationPermission.unableToDetermine) {
        await repository.updateEmergencyLocation(eventId: eventId, status: 'permission_denied');
        return;
      }
      final position = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(accuracy: LocationAccuracy.low, timeLimit: Duration(seconds: 10)),
      );
      await repository.updateEmergencyLocation(
        eventId: eventId,
        status: 'available',
        latitude: position.latitude,
        longitude: position.longitude,
        accuracyMeters: position.accuracy,
      );
    } catch (_) {
      await repository.updateEmergencyLocation(eventId: eventId, status: 'unavailable').catchError((_) => <String, dynamic>{});
    }
  }

  Future<JsonMap?> askTrustedCircleSupport({required String message, required List<String> contactIds, required bool confirmed}) async {
    securityBusy = true;
    notice = null;
    notifyListeners();
    try {
      final result = await repository.askTrustedCircleSupport(message: message.trim(), contactIds: contactIds, confirmed: confirmed);
      final status = stringValue(result['status']);
      setNotice(status == 'sent' ? 'Support request sent to the selected trusted contacts.' : 'The request was recorded, but delivery was not fully confirmed.', status == 'sent' ? NoticeType.success : NoticeType.warning);
      return result;
    } catch (error) {
      setNotice(_message(error, 'The support request could not be sent.'), NoticeType.error);
      return null;
    } finally {
      securityBusy = false;
      notifyListeners();
    }
  }

  void lock() {
    unawaited(repository.lockApp());
    unlocked = false;
    workspace = const WorkspaceData.empty();
    storageStatus = null;
    workspaceError = null;
    storageError = null;
    selectedCaseId = '';
    workspaceLoading = false;
    storageLoading = false;
    notifyListeners();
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
