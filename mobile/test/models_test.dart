import 'package:flutter_test/flutter_test.dart';

import 'package:zenom_mobile/models.dart';

void main() {
  test('workspace parsing preserves case records and nested evidence storage',
      () {
    final workspace = WorkspaceData.fromJson(<String, dynamic>{
      'cases': <dynamic>[
        <String, dynamic>{
          'id': 'case-1',
          'owner_id': 'user-1',
          'title': 'Neutral case',
          'description': 'Context',
          'created_at': '2026-10-17T09:00:00Z',
        },
      ],
      'incidents': <dynamic>[],
      'timeline': <dynamic>[],
      'evidence': <dynamic>[
        <String, dynamic>{
          'evidence_id': 'evidence-1',
          'owner_id': 'user-1',
          'case_id': 'case-1',
          'original_filename': 'record.pdf',
          'mime_type': 'application/pdf',
          'size_bytes': 42,
          'sha256': 'abc',
          'processing_status': 'complete',
          'review_status': 'user_review_required',
          'storage_status': 'uploaded',
          'evidence_storage_objects': <dynamic>[
            <String, dynamic>{
              'storage_provider_id': 'supabase_storage',
              'storage_account_id': 'private',
              'provider_object_ref': 'objects/evidence-1',
            },
          ],
        },
      ],
    });

    expect(workspace.cases.single.title, 'Neutral case');
    expect(workspace.evidence.single.storageObject?.providerObjectRef,
        'objects/evidence-1');
    expect(workspace.evidence.single.sizeBytes, 42);
  });

  test('typed edge-function results preserve operational status', () {
    final upload = EvidenceUploadResult.fromJson(<String, dynamic>{
      'status': 'reconciliation_required',
      'message': 'Review storage state.',
      'evidenceId': 'evidence-1',
      'sizeBytes': 42,
      'routingPolicy': 'private_default',
    });
    final action = EvidenceActionResult.fromJson(<String, dynamic>{
      'evidenceId': 'evidence-1',
      'status': 'consistent',
      'message': 'Verified.',
    });

    expect(upload.status, 'reconciliation_required');
    expect(upload.evidenceId, 'evidence-1');
    expect(upload.routingPolicy, 'private_default');
    expect(action.status, 'consistent');
    expect(action.message, 'Verified.');
  });
}
