import 'package:flutter_test/flutter_test.dart';
import 'package:zenom_mobile/emergency_location.dart';
import 'package:zenom_mobile/notification_models.dart';

void main() {
  group('googleMapsUrl', () {
    test('builds a link from the actual coordinates', () {
      expect(googleMapsUrl(18.52043, 73.856743),
          'https://www.google.com/maps?q=18.520430,73.856743');
      expect(googleMapsUrl(-33.8688, 151.2093),
          'https://www.google.com/maps?q=-33.868800,151.209300');
      expect(googleMapsUrl(0, 0),
          'https://www.google.com/maps?q=0.000000,0.000000');
    });

    test('rejects missing, non-finite and out-of-range coordinates', () {
      expect(googleMapsUrl(null, 73.8), isNull);
      expect(googleMapsUrl(18.5, null), isNull);
      expect(googleMapsUrl(double.nan, 73.8), isNull);
      expect(googleMapsUrl(18.5, double.infinity), isNull);
      expect(googleMapsUrl(90.1, 0), isNull);
      expect(googleMapsUrl(0, -180.1), isNull);
    });
  });

  group('location failure messages', () {
    test('every failure says the emergency continued without coordinates', () {
      for (final failure in LocationFailure.values) {
        final outcome = EmergencyLocationOutcome.unavailable(failure);
        expect(outcome.state, EmergencyLocationState.unavailable);
        expect(outcome.mapsUrl, isNull);
        expect(outcome.message, contains('No coordinates were attached'));
      }
    });

    test('permission problems map to the permission_denied server status', () {
      expect(locationFailureServerStatus(LocationFailure.consentOff),
          'permission_denied');
      expect(locationFailureServerStatus(LocationFailure.permissionDenied),
          'permission_denied');
      expect(
          locationFailureServerStatus(LocationFailure.timedOut), 'unavailable');
      expect(locationFailureServerStatus(LocationFailure.serviceDisabled),
          'unavailable');
    });
  });

  group('server outcome', () {
    final fix = LocationFix(
        latitude: 18.5,
        longitude: 73.8,
        accuracyMeters: 9.6,
        capturedAt: DateTime.utc(2026, 10, 26, 10));

    test('only an "available" response is reported as shared', () {
      final shared = EmergencyLocationOutcome.fromServer('available', fix,
          recipientCount: 1);
      expect(shared.state, EmergencyLocationState.shared);
      expect(
          shared.mapsUrl, 'https://www.google.com/maps?q=18.500000,73.800000');

      for (final status in <String>['', 'expired', 'unknown']) {
        final outcome = EmergencyLocationOutcome.fromServer(status, fix);
        expect(outcome.state, EmergencyLocationState.notAttached,
            reason: status);
        expect(outcome.mapsUrl, isNull);
      }
      expect(
          EmergencyLocationOutcome.fromServer('permission_denied', fix).state,
          EmergencyLocationState.unavailable);
    });

    test('distinguishes alerted, unalerted and stale outcomes', () {
      expect(
          EmergencyLocationOutcome.fromServer('available', fix,
                  recipientCount: 0)
              .message,
          contains('no linked Trusted Circle account received an alert'));
      expect(
          EmergencyLocationOutcome.fromServer('available', fix,
                  recipientCount: 3)
              .message,
          contains('cannot confirm it has been seen'));
      final stale = LocationFix(
          latitude: 1, longitude: 2, capturedAt: fix.capturedAt, stale: true);
      expect(EmergencyLocationOutcome.fromServer('available', stale).message,
          contains('not live'));
    });

    test('coordinate label includes rounded accuracy', () {
      expect(fix.coordinatesLabel, '18.50000, 73.80000 (±10 m)');
    });
  });

  group('NotificationRecord location', () {
    test('parses event location and exposes a Maps link when available', () {
      final record = NotificationRecord.fromJson(<String, dynamic>{
        'id': 'n1',
        'type': 'emergency',
        'title': 'Emergency',
        'body': 'An emergency event was recorded.',
        'createdAt': '2026-10-26T10:00:00Z',
        'triggerType': 'manual_emergency',
        'locationStatus': 'available',
        'latitude': 18.52043,
        'longitude': 73.856743,
        'accuracyMeters': 12,
        'locationCapturedAt': '2026-10-26T10:00:05Z',
        'locationStale': true,
      });
      expect(record.triggerType, 'manual_emergency');
      expect(record.accuracyMeters, 12.0);
      expect(record.locationStale, isTrue);
      expect(
          record.mapsUrl, 'https://www.google.com/maps?q=18.520430,73.856743');
      expect(
          record.copyWith(readAt: DateTime.utc(2026)).mapsUrl, record.mapsUrl);
    });

    test('has no Maps link unless the location status is available', () {
      final record = NotificationRecord.fromJson(<String, dynamic>{
        'id': 'n2',
        'locationStatus': 'unavailable',
        'latitude': 18.5,
        'longitude': 73.8,
      });
      expect(record.mapsUrl, isNull);
      expect(NotificationRecord.fromJson(<String, dynamic>{'id': 'n3'}).mapsUrl,
          isNull);
    });
  });
}
