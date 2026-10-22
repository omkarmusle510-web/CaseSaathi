import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import 'models.dart';
import 'notification_controller.dart';
import 'notification_models.dart';
import 'notification_storage.dart';
import 'repository.dart';
import 'widgets.dart';

class AppNotice {
  const AppNotice(this.message, this.type);

  final String message;
  final NoticeType type;
}

class ZenomController extends ChangeNotifier {
  ZenomController({
    required this.repository,
    required this.configured,
    PushClient? pushClient,
    InstallationStore? installationStore,
  }) : notifications = NotificationController(
          api: repository,
          pushClient: pushClient ??
              const UnavailablePushClient('Push delivery is disabled in the in-app-only implementation.'),
          installationStore:
              installationStore ?? SharedPreferencesInstallationStore(),
        ) {
    _session = repository.client.auth.currentSession;
    sessionLoading = configured;
    notifications.addListener(notifyListeners);
  }

  final ZenomRepository repository;
  final bool configured;
  final NotificationController notifications;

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
  double? _lastEmergencyLatitude;
  double? _lastEmergencyLongitude;
  double? _lastEmergencyAccuracy;
  DateTime? _lastEmergencyCapturedAt;

  Session? get session => _session;
  bool get canOperate =>
      configured &&
      _session != null &&
      unlocked &&
      securityStatus?.setupComplete == true;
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
    await notifications.initialize();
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
      notifications.onSessionEnded();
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
    notifications.onSessionStarted();
    notifyListeners();
    if (load) unawaited(refreshSecurity());
  }

  Future<void> disposeController() async {
    await _authSubscription?.cancel();
    _authSubscription = null;
    notifications.removeListener(notifyListeners);
    await notifications.disposeController();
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
      await notifications.revokeBeforeSessionEnd();
      await repository.client.auth.signOut();
      await notifications.clearForSignOut();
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

  Future<bool> setupAppPin(
      {required String pin,
      required String confirmation,
      required bool locationConsent}) async {
    securityBusy = true;
    securityError = null;
    notifyListeners();
    try {
      final effectiveLocationConsent =
          await _requestLocationPermissionForConsent(locationConsent);
      securityStatus = await repository.setupAppPin(
          pin: pin,
          confirmation: confirmation,
          locationConsent: effectiveLocationConsent);
      unlocked = false;
      setNotice(
          effectiveLocationConsent == locationConsent
              ? 'The app PIN was saved. Enter your PIN to unlock your workspace; Trusted Circle can be managed anytime in Settings → Security.'
              : 'The app PIN was saved without location permission. You can enable it later from Settings → Security.',
          effectiveLocationConsent == locationConsent
              ? NoticeType.success
              : NoticeType.warning);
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

  Future<JsonMap?> inviteTrustedContact({
    required String name,
    String email = '',
    required String relationship,
    String phone = '',
  }) async {
    securityBusy = true;
    notice = null;
    notifyListeners();
    try {
      final result = await repository.inviteTrustedContact(
          name: name.trim(),
          email: email.trim(),
          relationship: relationship.trim(),
          phone: phone.trim());
      await refreshSecurity();
      final resultStatus = stringValue(result['status']);
      final delivery = mapValue(result['delivery']);
      final deliveryStatus = stringValue(delivery['status']);
      final message = stringValue(
        result['message'],
        resultStatus == 'in_app_request_created'
            ? 'Pending in-app Trusted Circle request created. The recipient must sign in and accept.'
            : deliveryStatus == 'sent'
                ? 'Trusted Circle invitation email sent.'
                : 'Invitation recorded. Configure email delivery or share the private link directly.',
      );
      setNotice(
        message,
        resultStatus == 'in_app_request_created' || deliveryStatus == 'sent'
            ? NoticeType.success
            : NoticeType.warning,
      );
      return result;
    } catch (error) {
      setNotice(_message(error, 'The trusted contact invitation failed.'),
          NoticeType.error);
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
      setNotice('The trusted contact was revoked.', NoticeType.success);
    } catch (error) {
      setNotice(_message(error, 'The trusted contact could not be revoked.'),
          NoticeType.error);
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
      final effectiveEnabled =
          await _requestLocationPermissionForConsent(enabled);
      securityStatus = await repository.setLocationConsent(effectiveEnabled);
      setNotice(
          effectiveEnabled
              ? 'One-time emergency location consent enabled.'
              : enabled
                  ? 'Location permission was not granted; emergency location remains unavailable.'
                  : 'One-time emergency location consent disabled.',
          effectiveEnabled || !enabled
              ? NoticeType.success
              : NoticeType.warning);
    } catch (error) {
      setNotice(_message(error, 'Location consent could not be saved.'),
          NoticeType.error);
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
        await notifications.onUnlock();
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
      await repository
          .updateEmergencyLocation(
              eventId: eventId, status: 'permission_denied')
          .catchError((_) => <String, dynamic>{});
      return;
    }
    try {
      if (!await Geolocator.isLocationServiceEnabled()) {
        await repository.updateEmergencyLocation(
            eventId: eventId, status: 'unavailable');
        return;
      }
      final permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied ||
          permission == LocationPermission.deniedForever ||
          permission == LocationPermission.unableToDetermine) {
        await repository.updateEmergencyLocation(
            eventId: eventId, status: 'permission_denied');
        return;
      }
      final position = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
            accuracy: LocationAccuracy.low, timeLimit: Duration(seconds: 10)),
      );
      await repository.updateEmergencyLocation(
        eventId: eventId,
        status: 'available',
        latitude: position.latitude,
        longitude: position.longitude,
        accuracyMeters: position.accuracy,
        capturedAt: position.timestamp.toUtc(),
        stale: false,
      );
      _lastEmergencyLatitude = position.latitude;
      _lastEmergencyLongitude = position.longitude;
      _lastEmergencyAccuracy = position.accuracy;
      _lastEmergencyCapturedAt = position.timestamp.toUtc();
    } catch (_) {
      final capturedAt = _lastEmergencyCapturedAt;
      if (_lastEmergencyLatitude != null && _lastEmergencyLongitude != null && capturedAt != null && DateTime.now().toUtc().difference(capturedAt).inMinutes <= 15) {
        await repository.updateEmergencyLocation(
          eventId: eventId,
          status: 'available',
          latitude: _lastEmergencyLatitude,
          longitude: _lastEmergencyLongitude,
          accuracyMeters: _lastEmergencyAccuracy,
          capturedAt: capturedAt,
          stale: true,
        ).catchError((_) => <String, dynamic>{});
      } else {
        await repository.updateEmergencyLocation(eventId: eventId, status: 'unavailable').catchError((_) => <String, dynamic>{});
      }
    }
  }

  Future<void> triggerManualEmergency() async {
    if (!canOperate) return;
    securityBusy = true;
    securityError = null;
    notifyListeners();
    try {
      final key = '${DateTime.now().toUtc().microsecondsSinceEpoch}-${identityHashCode(this)}';
      final result = await repository.triggerEmergency(key);
      final eventId = nullableString(result['eventId']);
      lock();
      if (eventId != null) unawaited(_captureEmergencyLocation(eventId));
    } catch (error) {
      setNotice(_message(error, 'The emergency event could not be created.'), NoticeType.error);
    } finally {
      securityBusy = false;
      notifyListeners();
    }
  }

  Future<bool> _requestLocationPermissionForConsent(bool enabled) async {
    if (!enabled) return false;
    try {
      var permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied) {
        permission = await Geolocator.requestPermission();
      }
      return permission == LocationPermission.always ||
          permission == LocationPermission.whileInUse;
    } catch (_) {
      return false;
    }
  }

  Future<JsonMap?> askTrustedCircleSupport(
      {required String message,
      required List<String> contactIds,
      required bool confirmed}) async {
    securityBusy = true;
    notice = null;
    notifyListeners();
    try {
      final result = await repository.askTrustedCircleSupport(
          message: message.trim(),
          contactIds: contactIds,
          confirmed: confirmed);
      final status = stringValue(result['status']);
      setNotice(
          status == 'sent'
              ? 'Support request sent to the selected trusted contacts.'
              : 'The request was recorded, but delivery was not fully confirmed.',
          status == 'sent' ? NoticeType.success : NoticeType.warning);
      return result;
    } catch (error) {
      setNotice(_message(error, 'The support request could not be sent.'),
          NoticeType.error);
      return null;
    } finally {
      securityBusy = false;
      notifyListeners();
    }
  }

  void lock() {
    unawaited(repository.lockApp());
    notifications.onLock();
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

  Future<void> refreshNotifications() async {
    await notifications.refreshInbox();
  }

  Future<void> refreshNotificationPreferences() async {
    await notifications.refreshPreferences();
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
