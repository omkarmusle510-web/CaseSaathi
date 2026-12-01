import 'dart:async';

import 'package:geolocator/geolocator.dart';

const Duration emergencyLocationTimeout = Duration(seconds: 10);
const Duration emergencyLocationFreshness = Duration(minutes: 15);

String? googleMapsUrl(double? latitude, double? longitude) {
  if (latitude == null ||
      longitude == null ||
      !latitude.isFinite ||
      !longitude.isFinite ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180) {
    return null;
  }
  return 'https://www.google.com/maps?q=${latitude.toStringAsFixed(6)},${longitude.toStringAsFixed(6)}';
}

class LocationFix {
  const LocationFix({
    required this.latitude,
    required this.longitude,
    required this.capturedAt,
    this.accuracyMeters,
    this.stale = false,
  });

  final double latitude;
  final double longitude;
  final double? accuracyMeters;
  final DateTime capturedAt;
  final bool stale;

  String? get mapsUrl => googleMapsUrl(latitude, longitude);

  String get coordinatesLabel {
    final accuracy = accuracyMeters;
    final base =
        '${latitude.toStringAsFixed(5)}, ${longitude.toStringAsFixed(5)}';
    return accuracy != null && accuracy.isFinite
        ? '$base (±${accuracy.round()} m)'
        : base;
  }

  bool isFresh(DateTime now) =>
      now.toUtc().difference(capturedAt.toUtc()) <= emergencyLocationFreshness;
}

enum LocationFailure {
  consentOff,
  serviceDisabled,
  permissionDenied,
  timedOut,
  error,
}

class LocationLookup {
  const LocationLookup.found(LocationFix this.fix) : failure = null;
  const LocationLookup.failed(LocationFailure this.failure) : fix = null;

  final LocationFix? fix;
  final LocationFailure? failure;
}

String locationFailureReason(LocationFailure failure) => switch (failure) {
      LocationFailure.consentOff =>
        'Emergency location sharing is off in Settings → Security.',
      LocationFailure.serviceDisabled =>
        'Location services (GPS) are turned off on this device.',
      LocationFailure.permissionDenied =>
        'Location permission is not granted for CaseSaathi.',
      LocationFailure.timedOut =>
        'Your location could not be found within ${emergencyLocationTimeout.inSeconds} seconds.',
      LocationFailure.error => 'Your location could not be determined.',
    };

String locationFailureMessage(LocationFailure failure) =>
    '${locationFailureReason(failure)} No coordinates were attached to the emergency event.';

/// The server field value recorded when no coordinates are available.
String locationFailureServerStatus(LocationFailure failure) =>
    failure == LocationFailure.consentOff ||
            failure == LocationFailure.permissionDenied
        ? 'permission_denied'
        : 'unavailable';

enum EmergencyLocationState { locating, shared, unavailable, notAttached }

class EmergencyLocationOutcome {
  const EmergencyLocationOutcome(this.state, this.message, {this.fix});

  final EmergencyLocationState state;
  final String message;
  final LocationFix? fix;

  String? get mapsUrl => fix?.mapsUrl;

  static const locating = EmergencyLocationOutcome(
      EmergencyLocationState.locating,
      'Attaching your location to the emergency event…');

  factory EmergencyLocationOutcome.unavailable(LocationFailure failure) =>
      EmergencyLocationOutcome(
          EmergencyLocationState.unavailable, locationFailureMessage(failure));

  /// Builds the sender-facing result from the server's
  /// `update_emergency_location` response status.
  factory EmergencyLocationOutcome.fromServer(
      String serverStatus, LocationFix fix,
      {int? recipientCount}) {
    switch (serverStatus) {
      case 'available':
        final staleNote = fix.stale ? ' This is a recent, not live, fix.' : '';
        return EmergencyLocationOutcome(
          EmergencyLocationState.shared,
          switch (recipientCount) {
            null =>
              'The server confirmed your location was recorded with the emergency event.$staleNote',
            0 =>
              'The server confirmed your location was recorded with the emergency event, but no linked Trusted Circle account received an alert.$staleNote',
            _ =>
              'The server confirmed your location was recorded with the emergency event. Linked Trusted Circle accounts see it as a Google Maps link in their in-app alert; CaseSaathi cannot confirm it has been seen.$staleNote',
          },
          fix: fix,
        );
      case 'permission_denied':
        return EmergencyLocationOutcome.unavailable(LocationFailure.consentOff);
      case 'expired':
        return const EmergencyLocationOutcome(
            EmergencyLocationState.notAttached,
            'The emergency event expired before your location could be attached.');
      default:
        return const EmergencyLocationOutcome(
            EmergencyLocationState.notAttached,
            'Your location was found, but the server did not confirm it was attached to the alert.');
    }
  }
}

abstract class EmergencyLocator {
  Future<LocationLookup> locate();
}

enum LocationPermissionOutcome { granted, denied, blocked, unavailable }

/// Reads and requests the device-level location permission. The account-level
/// consent flag is shared with the website, so it cannot stand in for this.
abstract class LocationPermissionGateway {
  Future<LocationPermissionOutcome> current();

  Future<LocationPermissionOutcome> request();
}

class GeolocatorLocationPermissionGateway implements LocationPermissionGateway {
  const GeolocatorLocationPermissionGateway();

  @override
  Future<LocationPermissionOutcome> current() =>
      _read(Geolocator.checkPermission);

  @override
  Future<LocationPermissionOutcome> request() =>
      _read(Geolocator.requestPermission);

  Future<LocationPermissionOutcome> _read(
      Future<LocationPermission> Function() read) async {
    try {
      return switch (await read()) {
        LocationPermission.always ||
        LocationPermission.whileInUse =>
          LocationPermissionOutcome.granted,
        LocationPermission.denied => LocationPermissionOutcome.denied,
        LocationPermission.deniedForever => LocationPermissionOutcome.blocked,
        LocationPermission.unableToDetermine =>
          LocationPermissionOutcome.unavailable,
      };
    } catch (_) {
      return LocationPermissionOutcome.unavailable;
    }
  }
}

/// One-shot lookup. Never requests permission; consent and the OS permission
/// are granted earlier from Settings.
class GeolocatorEmergencyLocator implements EmergencyLocator {
  const GeolocatorEmergencyLocator();

  @override
  Future<LocationLookup> locate() async {
    try {
      if (!await Geolocator.isLocationServiceEnabled()) {
        return const LocationLookup.failed(LocationFailure.serviceDisabled);
      }
      final permission = await Geolocator.checkPermission();
      if (permission != LocationPermission.always &&
          permission != LocationPermission.whileInUse) {
        return const LocationLookup.failed(LocationFailure.permissionDenied);
      }
      try {
        final position = await Geolocator.getCurrentPosition(
          locationSettings: const LocationSettings(
              accuracy: LocationAccuracy.high,
              timeLimit: emergencyLocationTimeout),
        );
        return LocationLookup.found(_fix(position, stale: false));
      } on TimeoutException {
        final last = await Geolocator.getLastKnownPosition();
        if (last != null) {
          final fix = _fix(last, stale: true);
          if (fix.isFresh(DateTime.now())) return LocationLookup.found(fix);
        }
        return const LocationLookup.failed(LocationFailure.timedOut);
      }
    } on LocationServiceDisabledException {
      return const LocationLookup.failed(LocationFailure.serviceDisabled);
    } on PermissionDeniedException {
      return const LocationLookup.failed(LocationFailure.permissionDenied);
    } catch (_) {
      return const LocationLookup.failed(LocationFailure.error);
    }
  }

  LocationFix _fix(Position position, {required bool stale}) => LocationFix(
        latitude: position.latitude,
        longitude: position.longitude,
        accuracyMeters: position.accuracy,
        capturedAt: position.timestamp.toUtc(),
        stale: stale,
      );
}
