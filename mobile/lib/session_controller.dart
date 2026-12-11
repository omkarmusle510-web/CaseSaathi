import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart' show AppLifecycleState;
import 'package:supabase_flutter/supabase_flutter.dart';

import 'app_lock_policy.dart';
import 'complaint_draft_store.dart';
import 'emergency_location.dart';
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
    AppLockPolicy? lockPolicy,
    ComplaintDraftStore? draftStore,
    EmergencyLocator? locator,
    LocationPermissionGateway? locationPermissions,
  })  : lockPolicy = lockPolicy ?? AppLockPolicy(),
        draftStore = draftStore ?? ComplaintDraftStore(),
        locator = locator ?? const GeolocatorEmergencyLocator(),
        locationPermissions =
            locationPermissions ?? const GeolocatorLocationPermissionGateway(),
        notifications = NotificationController(
          api: repository,
          pushClient: pushClient ??
              const UnavailablePushClient(
                  'Push delivery is disabled in the in-app-only implementation.'),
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
  final AppLockPolicy lockPolicy;
  final ComplaintDraftStore draftStore;
  final EmergencyLocator locator;
  final LocationPermissionGateway locationPermissions;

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
  bool emergencyInFlight = false;
  RecoveryStatus? emergencyRecovery;
  EmergencyLocationOutcome? emergencyLocation;
  LocationFix? _lastEmergencyFix;
  bool _locationPromptShown = false;

  Session? get session => _session;

  @visibleForTesting
  set debugSession(Session? value) => _session = value;

  /// Mirrors the production auth subscription so tests can drive real
  /// [AuthState] transitions without a live Supabase backend.
  @visibleForTesting
  void debugHandleAuthState(AuthState state) {
    _setSession(state.session, event: state.event);
  }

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
        repository.client.auth.onAuthStateChange.listen(debugHandleAuthState);
    await notifications.initialize();
    // Supabase Flutter restores a persisted session during client initialization;
    // currentSession is the restored value and avoids inventing a local session.
    _setSession(repository.client.auth.currentSession, load: true);
  }

  void _setSession(Session? next, {bool load = true, AuthChangeEvent? event}) {
    // A routine access-token refresh is not a new sign-in. The upload request
    // itself triggers a refresh through getSession() whenever the JWT is near
    // expiry, so treating TOKEN_REFRESHED like a session change used to clear
    // the unlocked workspace and the app-unlock token mid-upload and bounce
    // the user from Evidence Vault back to the lock screen. Only a genuine
    // sign-in, sign-out, or initial restore may reset the workspace.
    if (next != null && event == AuthChangeEvent.tokenRefreshed) {
      _session = next;
      sessionLoading = false;
      notifyListeners();
      return;
    }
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
      emergencyRecovery = null;
      emergencyLocation = null;
      _lastEmergencyFix = null;
      _locationPromptShown = false;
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
    emergencyRecovery = null;
    emergencyLocation = null;
    _lastEmergencyFix = null;
    _locationPromptShown = false;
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
      final serverRecovery = securityStatus?.recovery;
      if (serverRecovery != null && !unlocked) {
        emergencyRecovery = serverRecovery;
      }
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

  Future<void> respondToTrustedRequest(String contactId,
      {required bool accept}) async {
    securityBusy = true;
    notice = null;
    notifyListeners();
    try {
      final result =
          await repository.respondToTrustedRequest(contactId, accept: accept);
      securityStatus = SecurityStatus.fromJson(result);
      setNotice(
          stringValue(
              result['message'],
              accept
                  ? 'Trusted Circle request accepted.'
                  : 'Trusted Circle request declined.'),
          accept ? NoticeType.success : NoticeType.info);
    } catch (error) {
      setNotice(
          _message(
              error,
              accept
                  ? 'The Trusted Circle request could not be accepted.'
                  : 'The Trusted Circle request could not be declined.'),
          NoticeType.error);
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
        emergencyRecovery = null;
        emergencyLocation = null;
        unlocked = true;
        await notifications.onUnlock();
        await refreshAll();
        unawaited(_promptForLocationPermission());
        return true;
      }
      if (result.eventId != null) {
        unawaited(_captureEmergencyLocation(result.eventId!));
        emergencyRecovery = result.recovery ??
            const RecoveryStatus(
              status: 'no_eligible_recovery_contact',
              message:
                  'The app is locked after the PIN lockout. No eligible recovery contact was available, so no code was created.',
            );
        return false;
      }
      securityError = switch (result.status) {
        'locked' ||
        'lockout' =>
          'The app is temporarily locked after repeated attempts or an emergency lockdown. Try your PIN again after the lockout period.',
        'setup_required' => 'App PIN setup is required before unlocking.',
        _ => 'PIN could not be verified.',
      };
      return false;
    } catch (error) {
      securityError = _message(error, 'PIN verification is unavailable.');
      return false;
    } finally {
      securityBusy = false;
      notifyListeners();
    }
  }

  Future<LocationLookup> previewEmergencyLocation() async {
    if (securityStatus?.locationConsent != true) {
      return const LocationLookup.failed(LocationFailure.consentOff);
    }
    return locator.locate();
  }

  Future<void> _captureEmergencyLocation(String eventId,
      {Future<LocationLookup>? preview, int? recipientCount}) async {
    emergencyLocation = EmergencyLocationOutcome.locating;
    notifyListeners();
    LocationLookup lookup;
    if (securityStatus?.locationConsent != true) {
      lookup = const LocationLookup.failed(LocationFailure.consentOff);
    } else {
      lookup = await (preview ?? locator.locate()).catchError(
          (_) => const LocationLookup.failed(LocationFailure.error));
    }
    final now = DateTime.now();
    final previewFix = lookup.fix;
    if (previewFix != null && !previewFix.isFresh(now)) {
      lookup = const LocationLookup.failed(LocationFailure.timedOut);
    }
    final last = _lastEmergencyFix;
    if (lookup.fix == null &&
        (lookup.failure == LocationFailure.timedOut ||
            lookup.failure == LocationFailure.error) &&
        last != null &&
        last.isFresh(now)) {
      lookup = LocationLookup.found(LocationFix(
          latitude: last.latitude,
          longitude: last.longitude,
          accuracyMeters: last.accuracyMeters,
          capturedAt: last.capturedAt,
          stale: true));
    }

    final fix = lookup.fix;
    EmergencyLocationOutcome outcome;
    if (fix == null) {
      final failure = lookup.failure ?? LocationFailure.error;
      outcome = EmergencyLocationOutcome.unavailable(failure);
      await repository
          .updateEmergencyLocation(
              eventId: eventId, status: locationFailureServerStatus(failure))
          .catchError((_) => <String, dynamic>{});
    } else {
      try {
        final response = await repository.updateEmergencyLocation(
          eventId: eventId,
          status: 'available',
          latitude: fix.latitude,
          longitude: fix.longitude,
          accuracyMeters: fix.accuracyMeters,
          capturedAt: fix.capturedAt,
          stale: fix.stale,
        );
        outcome = EmergencyLocationOutcome.fromServer(
            stringValue(response['status']), fix,
            recipientCount: recipientCount);
        if (!fix.stale) _lastEmergencyFix = fix;
      } catch (_) {
        outcome = EmergencyLocationOutcome.fromServer('', fix,
            recipientCount: recipientCount);
      }
    }
    emergencyLocation = outcome;
    notifyListeners();
  }

  Future<void> triggerManualEmergency(
      {Future<LocationLookup>? locationPreview}) async {
    if (emergencyInFlight || !canOperate) return;
    emergencyInFlight = true;
    securityBusy = true;
    securityError = null;
    // The unlock token must survive until the request is sent, so the server
    // session is revoked only after the backend responds.
    _enterLocalLock(revokeServerSession: false);
    emergencyLocation = null;
    emergencyRecovery = const RecoveryStatus(
      status: 'requesting',
      message:
          'Emergency lockdown is being recorded. Recovery options are being checked.',
    );
    notifyListeners();
    try {
      final key =
          'mobile-${DateTime.now().toUtc().microsecondsSinceEpoch}-${identityHashCode(this)}';
      final result = await repository.triggerEmergency(key);
      if (!result.recorded) {
        throw const ZenomRepositoryException(
            'The server did not return an emergency event.');
      }
      emergencyRecovery = result.recovery ??
          const RecoveryStatus(
            status: 'delivery_failed',
            message:
                'Emergency lockdown is active, but recovery status could not be confirmed. The app remains locked; try recovery delivery again later.',
            retryable: true,
          );
      final count = result.notifiedRecipientCount;
      setNotice(
        count > 0
            ? 'Emergency event recorded. In-app alerts were created for $count linked Trusted Circle account${count == 1 ? '' : 's'}; CaseSaathi cannot confirm they have been seen. Emergency services were not contacted.'
            : 'Emergency event recorded. No linked Trusted Circle account was available, so no alert was created. Emergency services were not contacted.',
        count > 0 ? NoticeType.success : NoticeType.warning,
      );
      unawaited(_captureEmergencyLocation(result.eventId!,
          preview: locationPreview, recipientCount: count));
    } catch (error) {
      emergencyRecovery = RecoveryStatus(
        status: 'event_unconfirmed',
        message:
            'Local lockdown is active, but the server did not confirm an emergency event (${_message(error, 'request failed')}). No Trusted Circle alert was created. Unlock with your app PIN to try again.',
      );
      emergencyLocation = const EmergencyLocationOutcome(
          EmergencyLocationState.notAttached,
          'No location was shared because the emergency event was not recorded.');
      setNotice(
          'The emergency event could not be confirmed. This device is locked locally.',
          NoticeType.error);
    } finally {
      unawaited(repository.lockApp());
      emergencyInFlight = false;
      securityBusy = false;
      notifyListeners();
    }
  }

  Future<bool> redeemRecoveryCode(String code) async {
    if (!RegExp(r'^\d{8}$').hasMatch(code)) {
      securityError = 'Enter the eight-digit recovery code.';
      notifyListeners();
      return false;
    }
    securityBusy = true;
    securityError = null;
    notifyListeners();
    try {
      final result = await repository.redeemEmergencyRecoveryCode(code);
      if (result.succeeded) {
        final unlockToken = result.appUnlockToken;
        if (unlockToken == null || unlockToken.isEmpty) {
          securityError = 'App unlock could not be issued.';
          return false;
        }
        emergencyRecovery = null;
        emergencyLocation = null;
        repository.setAppUnlockToken(unlockToken);
        unlocked = true;
        await notifications.onUnlock();
        unawaited(refreshSecurity());
        await refreshAll();
        return true;
      }
      final status = result.status.isEmpty ? 'invalid' : result.status;
      emergencyRecovery = RecoveryStatus(
        status: status,
        message: switch (status) {
          'too_many_attempts' =>
            'Too many recovery attempts were made. The code is no longer usable and the app remains locked.',
          'expired' =>
            'This recovery code has expired. Request a new code if delivery is still available.',
          'reused' =>
            'This recovery code was already used and cannot be reused.',
          'revoked' =>
            'This recovery code is no longer valid because the recovery relationship changed.',
          _ => 'That recovery code could not be verified.',
        },
        retryable: const <String>{
          'expired',
          'delivery_failed',
          'delivery_unavailable'
        }.contains(status),
        errorCode: emergencyRecovery?.errorCode,
      );
      return false;
    } catch (error) {
      securityError = _message(error, 'Recovery verification is unavailable.');
      return false;
    } finally {
      securityBusy = false;
      notifyListeners();
    }
  }

  Future<void> retryRecoveryDelivery() async {
    securityBusy = true;
    securityError = null;
    notifyListeners();
    try {
      emergencyRecovery = await repository.requestEmergencyRecovery() ??
          const RecoveryStatus(
            status: 'delivery_failed',
            message:
                'Recovery delivery could not be confirmed. The app remains locked.',
            retryable: true,
          );
    } catch (error) {
      emergencyRecovery = RecoveryStatus(
        status: 'delivery_failed',
        message: _message(
            error, 'Recovery delivery failed. The app remains locked.'),
        retryable: true,
      );
    } finally {
      securityBusy = false;
      notifyListeners();
    }
  }

  Future<bool> _requestLocationPermissionForConsent(bool enabled) async {
    if (!enabled) return false;
    var outcome = await locationPermissions.current();
    if (outcome == LocationPermissionOutcome.denied) {
      outcome = await runExternalInteraction(locationPermissions.request);
    }
    return outcome == LocationPermissionOutcome.granted;
  }

  /// Asks for the device location permission once per signed-in app session.
  /// Sign-in never depends on the answer: a decline only warns, and the
  /// account-level consent flag is never switched off here.
  Future<void> _promptForLocationPermission() async {
    final status = securityStatus;
    if (_locationPromptShown ||
        !configured ||
        _session == null ||
        !unlocked ||
        status == null ||
        status.recipientOnly ||
        !status.setupComplete) {
      return;
    }
    _locationPromptShown = true;
    final existing = await locationPermissions.current();
    if (existing == LocationPermissionOutcome.granted ||
        existing == LocationPermissionOutcome.unavailable) {
      return;
    }
    if (existing == LocationPermissionOutcome.blocked) {
      setNotice(
          'Location permission is blocked for CaseSaathi in your device settings. Until you allow it there, no location can be attached to an emergency alert.',
          NoticeType.warning);
      return;
    }
    final granted = await runExternalInteraction(locationPermissions.request) ==
        LocationPermissionOutcome.granted;
    if (!granted) {
      setNotice(
          'Location permission was not granted, so no location can be attached to an emergency alert. You can allow it anytime from Settings → Security.',
          NoticeType.warning);
      return;
    }
    if (status.locationConsent) {
      notifyListeners();
      return;
    }
    try {
      securityStatus = await repository.setLocationConsent(true);
      setNotice('Emergency location sharing is now enabled on this device.',
          NoticeType.success);
    } catch (_) {
      setNotice(
          'Location permission was granted, but emergency location consent could not be saved. Enable it from Settings → Security.',
          NoticeType.warning);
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

  void lock() => _enterLocalLock(revokeServerSession: true);

  void _enterLocalLock({required bool revokeServerSession}) {
    lockPolicy.reset();
    if (revokeServerSession) unawaited(repository.lockApp());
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

  void handleLifecycleState(AppLifecycleState state) {
    if (!unlocked || emergencyInFlight) return;
    if (lockPolicy.shouldLockOn(state)) lock();
  }

  Future<T> runExternalInteraction<T>(Future<T> Function() action) async {
    lockPolicy.beginExternalInteraction();
    try {
      return await action();
    } finally {
      lockPolicy.endExternalInteraction();
    }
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
      if (isAppUnlockRequiredError(error)) {
        lock();
        return;
      }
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
      if (isAppUnlockRequiredError(error)) {
        lock();
        return;
      }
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
    if (busy) return false;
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
      final stored = status == 'uploaded' || status == 'already_exists';
      if (status == 'reconciliation_required') {
        setNotice(
            result.message ??
                'Evidence needs reconciliation before it can be called stored and verified.',
            NoticeType.warning);
      } else if (stored) {
        setNotice(result.message ?? 'Evidence was uploaded and verified.',
            NoticeType.success);
      } else {
        setNotice(
            'Evidence returned an unrecognized storage state and remains selected for review.',
            NoticeType.warning);
      }
      return stored;
    } catch (error) {
      if (isAppUnlockRequiredError(error)) {
        lock();
        setNotice(
            'Your private workspace was locked. Unlock the app again to continue.',
            NoticeType.warning);
      } else {
        setNotice(_message(error, 'Evidence upload failed.'), NoticeType.error);
      }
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
      if (isAppUnlockRequiredError(error)) {
        lock();
        setNotice(
            'Your private workspace was locked. Unlock the app again to continue.',
            NoticeType.warning);
      } else {
        setNotice(
            _message(error, 'Evidence retrieval failed.'), NoticeType.error);
      }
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
      if (isAppUnlockRequiredError(error)) {
        lock();
        setNotice(
            'Your private workspace was locked. Unlock the app again to continue.',
            NoticeType.warning);
      } else {
        setNotice(_message(error, 'Evidence reconciliation failed.'),
            NoticeType.error);
      }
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
      if (isAppUnlockRequiredError(error)) {
        lock();
        setNotice(
            'Your private workspace was locked. Unlock the app again to continue.',
            NoticeType.warning);
      } else {
        setNotice(_message(error, 'The protected operation failed.'),
            NoticeType.error);
      }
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
