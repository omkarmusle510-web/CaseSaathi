import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:zenom_mobile/complaint_draft_store.dart';
import 'package:zenom_mobile/models.dart';
import 'package:zenom_mobile/repository.dart';

void main() {
  group('ComplaintDraftStore', () {
    setUp(() => SharedPreferences.setMockInitialValues(<String, Object>{}));

    test('statements persist per case and survive a new store instance',
        () async {
      await ComplaintDraftStore().save('case-a', 'Statement A');
      await ComplaintDraftStore().save('case-b', 'Statement B');

      final reloaded = ComplaintDraftStore();
      expect(await reloaded.load('case-a'), 'Statement A');
      expect(await reloaded.load('case-b'), 'Statement B');
      expect(await reloaded.load('case-c'), isEmpty);
    });

    test('clearing a statement removes the stored value', () async {
      final store = ComplaintDraftStore();
      await store.save('case-a', 'Statement A');
      await store.save('case-a', '');

      final preferences = await SharedPreferences.getInstance();
      expect(preferences.containsKey(ComplaintDraftStore.keyFor('case-a')),
          isFalse);
    });

    test('an empty case id never reads or writes', () async {
      final store = ComplaintDraftStore();
      await store.save('', 'orphan');
      expect(await store.load(''), isEmpty);
      final preferences = await SharedPreferences.getInstance();
      expect(preferences.getKeys(), isEmpty);
    });
  });

  group('emergency contract parsing', () {
    test('trigger result keeps alert outcome and recovery status', () {
      final result = EmergencyTriggerResult.fromJson(<String, dynamic>{
        'status': 'recorded',
        'eventId': 'event-1',
        'alertStatus': 'no_eligible_contacts',
        'notifiedRecipientCount': 0,
        'recovery': <String, dynamic>{
          'status': 'no_eligible_recovery_contact',
          'message': 'No eligible recovery contact.',
          'retryable': false,
        },
      });
      expect(result.recorded, isTrue);
      expect(result.notifiedRecipientCount, 0);
      expect(result.recovery?.status, 'no_eligible_recovery_contact');
      expect(result.recovery?.retryable, isFalse);
    });

    test('a response without an event id is not treated as recorded', () {
      final result = EmergencyTriggerResult.fromJson(<String, dynamic>{});
      expect(result.recorded, isFalse);
      expect(result.recovery, isNull);
    });

    test('PIN lockout responses expose locked state', () {
      final result = PinVerificationResult.fromJson(<String, dynamic>{
        'status': 'lockout',
        'locked': true,
        'eventId': 'event-2',
      });
      expect(result.succeeded, isFalse);
      expect(result.locked, isTrue);
      expect(result.eventId, 'event-2');
    });

    test('incoming Trusted Circle requests keep pending distinct from linked',
        () {
      final status = SecurityStatus.fromJson(<String, dynamic>{
        'incomingRequests': <dynamic>[
          <String, dynamic>{
            'id': 'c1',
            'name': 'Asha',
            'relationship': 'Sister',
            'status': 'pending',
            'recipientLinked': false,
          },
          <String, dynamic>{
            'id': 'c2',
            'status': 'accepted',
            'recipientLinked': true,
          },
          <String, dynamic>{'name': 'No id'},
        ],
      });
      expect(status.incomingRequests.map((r) => r.id), <String>['c1', 'c2']);
      expect(status.incomingRequests.first.recipientLinked, isFalse);
      expect(status.incomingRequests.last.recipientLinked, isTrue);
      expect(status.incomingRequests.last.name, isNotEmpty);
      expect(SecurityStatus.fromJson(<String, dynamic>{}).incomingRequests,
          isEmpty);
    });
  });

  group('evidenceContentType', () {
    test('uses the file extension', () {
      expect(evidenceContentType('photo.JPG', <int>[]).mimeType, 'image/jpeg');
      expect(evidenceContentType('record.pdf', <int>[]).mimeType,
          'application/pdf');
    });

    test('falls back to magic numbers, then octet-stream', () {
      final png = <int>[
        0x89,
        0x50,
        0x4E,
        0x47,
        0x0D,
        0x0A,
        0x1A,
        0x0A,
        0,
        0,
        0,
        0
      ];
      expect(evidenceContentType('noext', png).mimeType, 'image/png');
      expect(evidenceContentType('noext', <int>[1, 2, 3]).mimeType,
          'application/octet-stream');
    });
  });
}
