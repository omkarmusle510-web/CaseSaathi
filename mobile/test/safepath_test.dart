import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:zenom_mobile/models.dart';
import 'package:zenom_mobile/repository.dart';
import 'package:zenom_mobile/screens/safepath_screen.dart';
import 'package:zenom_mobile/session_controller.dart';
import 'package:zenom_mobile/theme.dart';
import 'package:zenom_mobile/widgets.dart';

class _RecordingHttpClient extends http.BaseClient {
  _RecordingHttpClient(this.handler);

  final Future<http.Response> Function(http.BaseRequest request, String body)
      handler;

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    final bytes = await request.finalize().toBytes();
    final body = utf8.decode(bytes);
    final response = await handler(request, body);
    return http.StreamedResponse(
      Stream<List<int>>.value(response.bodyBytes),
      response.statusCode,
      headers: response.headers,
      request: request,
    );
  }
}

class _FakeSafePathRepository extends ZenomRepository {
  _FakeSafePathRepository()
      : super(
          client: SupabaseClient(
            'http://localhost:54321',
            'test-anon-key',
            authOptions: const AuthClientOptions(autoRefreshToken: false),
          ),
          supabaseUrl: 'http://localhost:54321',
          anonKey: 'test-anon-key',
        );

  final List<Map<String, dynamic>> requests = <Map<String, dynamic>>[];
  Completer<LegalNavigatorResult>? pendingResult;
  Object? nextError;
  LegalNavigatorResult nextResult = _sampleStructuredResult();

  @override
  Future<LegalNavigatorResult> askLegalNavigator({
    required String query,
    String? jurisdiction,
    String? topic,
    int topK = 6,
    bool? webResearch,
    String? asOfDate,
  }) {
    requests.add(<String, dynamic>{
      'query': query,
      'jurisdiction': jurisdiction,
      'topic': topic,
      'topK': topK,
      'webResearch': webResearch,
      'asOfDate': asOfDate,
    });
    final error = nextError;
    if (error != null) {
      nextError = null;
      return Future<LegalNavigatorResult>.error(error);
    }
    final pending = pendingResult;
    if (pending != null) {
      pendingResult = null;
      return pending.future;
    }
    return Future<LegalNavigatorResult>.value(nextResult);
  }
}

Session _testSession() => Session(
      accessToken: 'test-access-token',
      tokenType: 'bearer',
      user: const User(
        id: 'user-1',
        appMetadata: <String, dynamic>{},
        userMetadata: <String, dynamic>{},
        aud: 'authenticated',
        createdAt: '2026-01-01T00:00:00Z',
      ),
    );

ZenomController _unlockedController(_FakeSafePathRepository repository) {
  final controller = ZenomController(
    repository: repository,
    configured: true,
  )
    ..debugSession = _testSession()
    ..sessionLoading = false
    ..securityStatus = SecurityStatus.fromJson(<String, dynamic>{
      'pinConfigured': true,
      'setupComplete': true,
      'trustedContactCount': 0,
      'contacts': <dynamic>[],
    })
    ..unlocked = true;
  repository.setAppUnlockToken('unlock-token');
  return controller;
}

Widget _wrapSafePath(
  ZenomController controller, {
  SafePathUrlLauncher? onLaunchUrl,
}) {
  return MaterialApp(
    theme: ZenomTheme.light(),
    home: Scaffold(
      body: SafePathScreen(
        controller: controller,
        onLaunchUrl: onLaunchUrl,
      ),
    ),
  );
}

Map<String, dynamic> _sampleOldFlatJson() => <String, dynamic>{
      'query': 'How do I preserve messages?',
      'triage': <String, dynamic>{
        'blocked': false,
        'decision': 'allow',
        'message': null,
      },
      'answer': <String, dynamic>{
        'status': 'grounded',
        'text': 'Keep original message threads and note timestamps.',
        'claims': <dynamic>[
          <String, dynamic>{
            'text': 'Original records help establish chronology.',
            'citation_chunk_ids': <String>['chunk-old-1'],
          },
        ],
      },
      'citations': <dynamic>[
        <String, dynamic>{
          'citation_id': 'C1',
          'chunk_id': 'chunk-old-1',
          'title': 'Evidence Preservation Guidance',
          'section': 'Digital records',
          'source_url': 'https://indiacode.nic.in/handle/123456789/20063',
          'publisher': 'India Code',
          'quote': 'Preserve full message headers and original files.',
          'page': '4',
          'document_type': 'legislation',
        },
      ],
      'retrieval': <String, dynamic>{
        'status': 'hybrid_rrf',
        'count': 1,
        'embedding_provider': 'nvidia',
        'embedding_model': 'nvidia/nemotron-3-embed-1b',
      },
      'warnings': <String>['Verify dates with the latest official text.'],
    };

Map<String, dynamic> _sampleStructuredJson() => <String, dynamic>{
      'query': 'Someone created a fake Instagram profile with my photos.',
      'triage': <String, dynamic>{
        'blocked': false,
        'decision': 'caution',
        'category': 'online_harassment',
        'message': 'This is general legal information, not legal advice.',
      },
      'safety_notice': null,
      'classification': <String, dynamic>{
        'jurisdiction': 'Maharashtra (India)',
        'topic': 'Impersonation and identity misuse',
        'query_kind': 'rights_and_protections',
        'primary_category': 'impersonation_and_identity_misuse',
        'secondary_intents': <String>[
          'reporting_procedures',
          'evidence_preservation',
        ],
      },
      'answer': <String, dynamic>{
        'status': 'grounded',
        'answer_type': 'complex',
        'text': 'Flat compatibility text should not replace structured cards.',
        'summary':
            'Impersonation using personal photographs engages identity theft and privacy rules in India alongside platform and police reporting channels.',
        'immediate_safety': <String>[
          'Check account login activity and enable two-factor authentication.',
        ],
        'legal_framework': <String>[
          'Information Technology Act, 2000 addresses electronic identity misuse.',
        ],
        'applicable_provisions': <dynamic>[
          <String, dynamic>{
            'provision': 'Section 66C & 66E',
            'act': 'Information Technology Act, 2000',
            'summary':
                'Addresses dishonest use of unique identification features and privacy violations.',
            'commencement_status': 'in_force',
            'citation_ids': <String>['C1'],
          },
          <String, dynamic>{
            'provision': 'Section 18 (Consent Manager)',
            'act': 'Digital Personal Data Protection Act, 2023',
            'summary':
                'Board rules have staggered effective dates under official notifications.',
            'commencement_status': 'partially_commenced',
            'citation_ids': <String>['C2'],
          },
        ],
        'practical_next_steps': <String>[
          'Report the impersonating account directly inside the platform.',
        ],
        'reporting_options': <String>[
          'File a cybercrime report on cybercrime.gov.in or call 1930 for financial fraud.',
        ],
        'evidence_preservation': <String>[],
        'important_limitations': <String>[
          'Commencement dates for some DPDP obligations are phased.',
        ],
        'follow_up_questions': <String>[
          'How do I file a complaint on cybercrime.gov.in?',
        ],
        'claims': <dynamic>[
          <String, dynamic>{
            'text':
                'Section 66C covers fraudulent or dishonest use of another person identity feature.',
            'citation_ids': <String>['C1'],
            'citation_chunk_ids': <String>['chunk-curated-1'],
            'citation_source_ids': <String>['src-curated-1'],
          },
        ],
      },
      'citations': <dynamic>[
        <String, dynamic>{
          'citation_id': 'C1',
          'chunk_id': 'chunk-curated-1',
          'source_id': 'src-curated-1',
          'source_kind': 'approved_knowledge',
          'source_tier': 'curated_official',
          'source_category': 'curated_official',
          'verification_status': 'approved_corpus',
          'approval_status': 'approved',
          'source_quality': 'official_primary',
          'title': 'Information Technology Act, 2000',
          'section': 'Section 66C',
          'page': '28',
          'source_url': 'https://www.indiacode.nic.in/handle/123456789/1999',
          'canonical_url': 'https://www.indiacode.nic.in/handle/123456789/1999',
          'publisher': 'India Code / MeitY',
          'publication_date': '2000-06-09',
          'document_type': 'legislation',
          'jurisdiction': 'India',
          'content_hash': 'hash-c1',
          'quote': 'Whoever, fraudulently or dishonestly makes use of...',
        },
        <String, dynamic>{
          'citation_id': 'C2',
          'chunk_id': 'chunk-live-1',
          'source_id': 'src-live-1',
          'source_kind': 'question_specific_web',
          'source_tier': 'live_official',
          'source_category': 'live_official',
          'verification_status': 'verified',
          'approval_status': 'pending',
          'source_quality': 'official_primary',
          'title': 'DPDP Commencement Notification',
          'section': 'Phased schedule',
          'source_url': '',
          'canonical_url': 'https://www.meity.gov.in/dpdp-commencement',
          'publisher': 'MeitY',
          'publication_date': '2025-11-14',
          'retrieved_at': '2026-12-08T10:15:00Z',
          'document_type': 'web_research',
          'jurisdiction': 'India',
          'content_hash': 'hash-c2',
          'quote': 'Provisions commence on staggered notified dates.',
        },
        <String, dynamic>{
          'citation_id': 'C3',
          'chunk_id': 'chunk-internal-1',
          'source_id': 'src-internal-1',
          'source_kind': 'approved_knowledge',
          'source_tier': 'internal_guidance',
          'source_category': 'internal_guidance',
          'verification_status': 'verified_internal',
          'approval_status': 'approved',
          'source_quality': 'internal',
          'title': 'CaseSaathi Incident Documentation Checklist',
          'section': 'Account takeover',
          'source_url': 'https://casesaathi.local/guidance/security',
          'publisher': 'CaseSaathi Guidance',
          'document_type': 'zenom_guidance',
          'jurisdiction': 'India',
          'quote': 'Record profile URLs and timestamps safely.',
        },
      ],
      'retrieval': <String, dynamic>{
        'status': 'hybrid_rrf_web_research',
        'count': 2,
        'embedding_provider': 'nvidia',
        'embedding_model': 'nvidia/nemotron-3-embed-1b',
        'web_research_chunk_count': 1,
        'sufficiency_status': 'partial',
      },
      'research': <String, dynamic>{
        'status': 'completed',
        'provider': 'tavily',
        'trigger_reasons': <String>['commencement_check'],
        'candidates_count': 3,
        'verified_source_count': 2,
        'verified_chunk_count': 2,
        'sources': <dynamic>[
          <String, dynamic>{
            'source_id': 'src-live-1',
            'title': 'DPDP Commencement Notification',
            'publisher': 'MeitY',
            'source_url': '',
            'canonical_url': 'https://www.meity.gov.in/dpdp-commencement',
            'publication_date': '2025-11-14',
            'retrieved_at': '2026-12-08T10:15:00Z',
            'source_tier': 'live_official',
            'source_category': 'live_official',
            'source_quality': 'official_primary',
            'verification_status': 'verified',
            'approval_status': 'pending',
            'excerpt': 'Staggered commencement table.',
          },
          <String, dynamic>{
            'source_id': 'src-secondary-1',
            'title': 'Online Impersonation Help Explainer',
            'publisher': 'Digital Rights Blog',
            'source_url': 'https://example.org/impersonation-guide',
            'canonical_url': 'https://example.org/impersonation-guide',
            'publication_date': '2026-01-10',
            'retrieved_at': '2026-12-08T10:16:00Z',
            'source_tier': 'secondary_context',
            'source_category': 'secondary_context',
            'source_quality': 'other',
            'verification_status': 'verified',
            'approval_status': 'pending',
            'excerpt': 'Background overview for platform reporting workflows.',
          },
        ],
      },
      'follow_up_question': 'Which state police cyber unit applies to you?',
      'warnings': <String>[
        'Live web sources are provisional and pending human legal review.',
      ],
    };

LegalNavigatorResult _sampleStructuredResult() =>
    LegalNavigatorResult.fromJson(_sampleStructuredJson());

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  group('LegalNavigatorResult model parsing', () {
    test('parses backward-compatible old flat JSON without new fields', () {
      final result = LegalNavigatorResult.fromJson(_sampleOldFlatJson());

      expect(result.query, 'How do I preserve messages?');
      expect(result.triage.blocked, isFalse);
      expect(result.triage.decision, 'allow');
      expect(result.triage.category, isNull);
      expect(result.safetyNotice, isNull);
      expect(result.classification, isNull);
      expect(result.research, isNull);
      expect(result.followUpQuestion, isNull);

      expect(result.answer.status, 'grounded');
      expect(
        result.answer.text,
        'Keep original message threads and note timestamps.',
      );
      expect(result.answer.summary, isNull);
      expect(result.answer.applicableProvisions, isEmpty);
      expect(result.answer.claims.single.citationChunkIds,
          <String>['chunk-old-1']);
      expect(result.answer.claims.single.citationIds, isEmpty);

      expect(result.citations.single.citationId, 'C1');
      expect(result.citations.single.page, '4');
      expect(result.citations.single.sourceTier, isNull);
      expect(result.retrieval.status, 'hybrid_rrf');
      expect(result.retrieval.webResearchChunkCount, isNull);
      expect(result.warnings,
          <String>['Verify dates with the latest official text.']);
    });

    test('parses full Phase 1/Phase 2 structured JSON envelope', () {
      final result = LegalNavigatorResult.fromJson(_sampleStructuredJson());

      expect(result.triage.category, 'online_harassment');
      expect(result.classification?.jurisdiction, 'Maharashtra (India)');
      expect(result.classification?.primaryCategory,
          'impersonation_and_identity_misuse');
      expect(result.classification?.secondaryIntents,
          <String>['reporting_procedures', 'evidence_preservation']);

      expect(result.answer.answerType, 'complex');
      expect(result.answer.summary, contains('Impersonation'));
      expect(result.answer.immediateSafety, hasLength(1));
      expect(result.answer.legalFramework, hasLength(1));
      expect(result.answer.applicableProvisions, hasLength(2));
      expect(result.answer.applicableProvisions.first.commencementStatus,
          'in_force');
      expect(result.answer.applicableProvisions.last.commencementStatus,
          'partially_commenced');
      expect(result.answer.practicalNextSteps, hasLength(1));
      expect(result.answer.reportingOptions, hasLength(1));
      expect(result.answer.evidencePreservation, isEmpty);
      expect(result.answer.importantLimitations, hasLength(1));
      expect(result.answer.followUpQuestions,
          <String>['How do I file a complaint on cybercrime.gov.in?']);
      expect(result.answer.claims.single.citationIds, <String>['C1']);
      expect(result.answer.claims.single.citationSourceIds,
          <String>['src-curated-1']);

      expect(result.citations, hasLength(3));
      expect(result.citations[0].sourceTier, 'curated_official');
      expect(result.citations[0].verificationStatus, 'approved_corpus');
      expect(result.citations[0].approvalStatus, 'approved');
      expect(result.citations[1].effectiveUrl,
          'https://www.meity.gov.in/dpdp-commencement');
      expect(result.citations[1].retrievedAt, '2026-12-08T10:15:00Z');

      expect(result.retrieval.webResearchChunkCount, 1);
      expect(result.retrieval.sufficiencyStatus, 'partial');
      expect(result.research?.status, 'completed');
      expect(result.research?.triggerReasons, <String>['commencement_check']);
      expect(result.research?.sources, hasLength(2));
      expect(result.research?.sources.last.sourceTier, 'secondary_context');
      expect(result.followUpQuestion,
          'Which state police cyber unit applies to you?');

      final legacyResearch = ExternalResearchSource.fromJson(<String, dynamic>{
        'source_id': 'src-legacy',
        'discovered_url': 'https://cybercrime.gov.in/Webform/FAQ.aspx',
        'title': 'NCRP FAQ',
        'publisher': 'MHA',
        'verification_status': 'verified',
        'approval_status': 'pending',
        'content_excerpt': 'Legacy excerpt.',
      });
      expect(legacyResearch.effectiveUrl,
          'https://cybercrime.gov.in/Webform/FAQ.aspx');
      expect(legacyResearch.excerpt, 'Legacy excerpt.');
    });
  });

  group('ZenomRepository.askLegalNavigator contract', () {
    test('omits topic when topic is null or Auto-detect', () async {
      final recordedBodies = <Map<String, dynamic>>[];
      final recordedHeaders = <Map<String, String>>[];
      final httpClient = _RecordingHttpClient((request, body) async {
        recordedHeaders.add(request.headers);
        recordedBodies.add(jsonDecode(body) as Map<String, dynamic>);
        return http.Response(
          jsonEncode(_sampleOldFlatJson()),
          200,
          headers: <String, String>{'content-type': 'application/json'},
        );
      });
      final client = SupabaseClient(
        'https://example.supabase.co',
        'anon-key',
        httpClient: httpClient,
        authOptions: const AuthClientOptions(autoRefreshToken: false),
      );
      final repo = ZenomRepository(
        client: client,
        supabaseUrl: 'https://example.supabase.co',
        anonKey: 'anon-key',
      )..setAppUnlockToken('lock-123');

      await repo.askLegalNavigator(
        query: 'What are my rights for fake profiles?',
        jurisdiction: 'India',
        topic: 'Auto-detect',
      );
      await repo.askLegalNavigator(
        query: 'How do I report stalking in Pune?',
        jurisdiction: 'Maharashtra (India)',
        topic: null,
        topK: 8,
        webResearch: false,
        asOfDate: '2026-12-08',
      );
      await repo.askLegalNavigator(
        query: 'How to preserve chats?',
        jurisdiction: 'India',
        topic: 'Preserving records',
      );

      expect(recordedBodies, hasLength(3));
      expect(recordedBodies[0].containsKey('topic'), isFalse);
      expect(recordedBodies[0]['jurisdiction'], 'India');
      expect(recordedBodies[0]['topK'], 6);
      expect(recordedHeaders[0]['x-zenom-app-lock'], 'lock-123');

      expect(recordedBodies[1].containsKey('topic'), isFalse);
      expect(recordedBodies[1]['jurisdiction'], 'Maharashtra (India)');
      expect(recordedBodies[1]['topK'], 8);
      expect(recordedBodies[1]['webResearch'], isFalse);
      expect(recordedBodies[1]['asOfDate'], '2026-12-08');

      expect(recordedBodies[2]['topic'], 'Preserving records');
    });
  });

  group('SafePathScreen UI & interactions', () {
    testWidgets('defaults to Auto-detect and sends null topic on submit',
        (WidgetTester tester) async {
      final repository = _FakeSafePathRepository();
      final controller = _unlockedController(repository);

      await tester.pumpWidget(_wrapSafePath(controller));

      expect(find.text('Auto-detect'), findsOneWidget);
      expect(find.text('India'), findsOneWidget);

      await tester.enterText(
        find.byType(TextField),
        'Someone made a fake profile using my photos.',
      );
      await tester.pump();

      await tester.tap(find.text('Explore guidance'));
      await tester.pumpAndSettle();

      expect(repository.requests, hasLength(1));
      expect(repository.requests.single['jurisdiction'], 'India');
      expect(repository.requests.single['topic'], isNull);
    });

    testWidgets(
        'renders non-empty structured sections, badges, follow-ups, warnings, and External sources consulted',
        (WidgetTester tester) async {
      final repository = _FakeSafePathRepository()
        ..nextResult = _sampleStructuredResult();
      final controller = _unlockedController(repository);
      final launchedUrls = <Uri>[];

      await tester.pumpWidget(
        _wrapSafePath(
          controller,
          onLaunchUrl: (uri) async {
            launchedUrls.add(uri);
            return true;
          },
        ),
      );

      await tester.enterText(
        find.byType(TextField),
        'Someone created a fake Instagram profile with my photos.',
      );
      await tester.pump();
      await tester.tap(find.text('Explore guidance'));
      await tester.pumpAndSettle();

      // Scroll through ListView so all answer sections & sources are built.
      final listView = find.byType(Scrollable).first;
      await tester.scrollUntilVisible(
        find.text('Summary'),
        200,
        scrollable: listView,
      );

      // Structured section cards (only non-empty sections).
      expect(find.text('Summary'), findsOneWidget);
      expect(
        find.text(
            'Flat compatibility text should not replace structured cards.'),
        findsNothing,
      );
      expect(find.text('Immediate safety steps'), findsOneWidget);
      await tester.scrollUntilVisible(
        find.text('Legal framework & applicable provisions'),
        200,
        scrollable: listView,
      );
      expect(
        find.text('Legal framework & applicable provisions'),
        findsOneWidget,
      );
      expect(find.text('In force'), findsOneWidget);
      expect(find.text('Partially commenced'), findsOneWidget);

      await tester.scrollUntilVisible(
        find.text('Important limitations'),
        200,
        scrollable: listView,
      );
      expect(find.text('Practical next steps'), findsOneWidget);
      expect(
        find.text(
          'File a cybercrime report on cybercrime.gov.in or call 1930 for financial fraud.',
        ),
        findsOneWidget,
      );
      expect(find.text('Important limitations'), findsOneWidget);
      expect(find.text('Evidence preservation'), findsNothing);

      await tester.scrollUntilVisible(
        find.text('Claims and sources'),
        200,
        scrollable: listView,
      );
      expect(find.text('Claims and sources'), findsOneWidget);

      // Warnings visible.
      await tester.scrollUntilVisible(
        find.text('Warnings & retrieval notices'),
        200,
        scrollable: listView,
      );
      expect(find.text('Warnings & retrieval notices'), findsOneWidget);
      expect(
        find.text(
          'Live web sources are provisional and pending human legal review.',
        ),
        findsOneWidget,
      );

      // External sources consulted grouping, trust badges, dates, and launch.
      await tester.scrollUntilVisible(
        find.text('External sources consulted'),
        200,
        scrollable: listView,
      );
      expect(find.text('External sources consulted'), findsOneWidget);
      expect(find.text('Curated official sources'), findsOneWidget);
      expect(find.text('Live official sources'), findsOneWidget);

      expect(find.textContaining('India Code / MeitY'), findsOneWidget);
      expect(find.textContaining('Published: 2000-06-09'), findsOneWidget);
      expect(find.text('Verified corpus'), findsOneWidget);
      expect(find.text('Approved'), findsAtLeastNWidgets(1));

      await tester.scrollUntilVisible(
        find.text('Open source · www.meity.gov.in'),
        200,
        scrollable: listView,
      );
      expect(find.text('Provisional / Live-verified'), findsAtLeastNWidgets(1));
      expect(find.textContaining('Retrieved: 2026-12-08'),
          findsAtLeastNWidgets(1));
      expect(find.text('Pending review'), findsAtLeastNWidgets(1));

      // Tap source using canonicalUrl fallback (live official source).
      final liveSourceLink = find.text('Open source · www.meity.gov.in');
      await tester.ensureVisible(liveSourceLink);
      await tester.pumpAndSettle();
      await tester.tap(liveSourceLink);
      await tester.pumpAndSettle();

      expect(
        launchedUrls,
        <Uri>[Uri.parse('https://www.meity.gov.in/dpdp-commencement')],
      );

      await tester.scrollUntilVisible(
        find.text('Secondary contextual references'),
        200,
        scrollable: listView,
      );
      expect(find.text('Secondary contextual references'), findsOneWidget);
      expect(
        find.text('Contextual only / Not primary legal authority'),
        findsAtLeastNWidgets(1),
      );

      await tester.scrollUntilVisible(
        find.text('CaseSaathi internal guidance'),
        200,
        scrollable: listView,
      );
      expect(find.text('CaseSaathi internal guidance'), findsOneWidget);
      expect(
        find.text('Internal guidance / Not legislation'),
        findsAtLeastNWidgets(1),
      );

      // Follow-up chip pre-fills and submits.
      final followUp =
          find.text('How do I file a complaint on cybercrime.gov.in?');
      await tester.scrollUntilVisible(
        followUp,
        -250,
        scrollable: listView,
      );
      await tester.ensureVisible(followUp);
      await tester.pumpAndSettle();
      await tester.tap(followUp);
      await tester.pumpAndSettle();

      expect(repository.requests, hasLength(2));
      expect(
        repository.requests.last['query'],
        'How do I file a complaint on cybercrime.gov.in?',
      );
    });

    testWidgets('launches url_launcher channel with actual sourceUrl',
        (WidgetTester tester) async {
      final calls = <MethodCall>[];
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(
        const MethodChannel('plugins.flutter.io/url_launcher'),
        (call) async {
          calls.add(call);
          return true;
        },
      );
      addTearDown(() {
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(
          const MethodChannel('plugins.flutter.io/url_launcher'),
          null,
        );
      });

      final repository = _FakeSafePathRepository()
        ..nextResult = LegalNavigatorResult.fromJson(_sampleOldFlatJson());
      final controller = _unlockedController(repository);

      await tester.pumpWidget(_wrapSafePath(controller));
      await tester.enterText(
          find.byType(TextField), 'How do I preserve messages?');
      await tester.pump();
      await tester.tap(find.text('Explore guidance'));
      await tester.pumpAndSettle();

      final link = find.text('Open source · indiacode.nic.in');
      await tester.scrollUntilVisible(
        link,
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.ensureVisible(link);
      await tester.pumpAndSettle();
      await tester.tap(link);
      await tester.pumpAndSettle();

      expect(
        calls.any(
            (call) => call.arguments.toString().contains('indiacode.nic.in')),
        isTrue,
      );
    });

    testWidgets(
        'shows loading, error retry, abstention, and urgent handoff states',
        (WidgetTester tester) async {
      final repository = _FakeSafePathRepository();
      final controller = _unlockedController(repository);

      await tester.pumpWidget(_wrapSafePath(controller));
      await tester.enterText(find.byType(TextField), 'What should I do?');
      await tester.pump();

      // Loading state.
      final pending = Completer<LegalNavigatorResult>();
      repository.pendingResult = pending;
      await tester.tap(find.text('Explore guidance'));
      await tester.pump();

      expect(find.text('Retrieving trusted sources…'), findsOneWidget);
      await tester.drag(find.byType(ListView), const Offset(0, -250));
      await tester.pump();
      expect(find.byType(LoadingState), findsOneWidget);

      // Transition from loading to error state.
      pending.completeError(
        const ZenomRepositoryException('Backend temporarily unavailable.'),
      );
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(
        find.byType(ErrorState),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.byType(ErrorState), findsOneWidget);
      expect(find.text('Backend temporarily unavailable.'), findsOneWidget);
      expect(find.text('Try again'), findsOneWidget);

      // Retry succeeds with abstention result.
      repository.nextResult = LegalNavigatorResult.fromJson(<String, dynamic>{
        'query': 'What should I do?',
        'triage': <String, dynamic>{
          'blocked': false,
          'decision': 'allow',
        },
        'answer': <String, dynamic>{
          'status': 'no_supporting_sources',
          'claims': <dynamic>[],
        },
        'citations': <dynamic>[],
        'retrieval': <String, dynamic>{'status': 'no_matches'},
        'warnings': <String>['No official passage matched this question.'],
      });
      await tester.tap(find.text('Try again'));
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(
        find.text('NO SUPPORTING SOURCES'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text('NO SUPPORTING SOURCES'), findsOneWidget);
      expect(find.text('The indexed sources do not support an answer'),
          findsOneWidget);
      expect(find.text('No official passage matched this question.'),
          findsOneWidget);

      // Urgent handoff state.
      repository.nextResult = LegalNavigatorResult.fromJson(<String, dynamic>{
        'query': 'Someone is outside my house right now.',
        'triage': <String, dynamic>{
          'blocked': true,
          'decision': 'urgent_handoff',
          'category': 'immediate_danger',
          'message': 'Call 112 immediately.',
        },
        'safety_notice':
            'Your immediate safety comes first. Call 112 in India.',
        'answer': <String, dynamic>{
          'status': 'blocked',
          'answer_type': 'urgent_handoff',
          'text': 'Move to a safe place with trusted people.',
          'claims': <dynamic>[],
        },
        'citations': <dynamic>[],
        'retrieval': <String, dynamic>{'status': 'not_run'},
        'warnings': <String>[],
      });
      final submitButton = find.text('Explore guidance');
      await tester.scrollUntilVisible(
        submitButton,
        -250,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.ensureVisible(submitButton);
      await tester.pumpAndSettle();
      await tester.tap(submitButton);
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(
        find.text('URGENT HANDOFF'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text('URGENT HANDOFF'), findsOneWidget);
      expect(
        find.text('Your immediate safety comes first. Call 112 in India.'),
        findsOneWidget,
      );
      expect(find.text('Move to a safe place with trusted people.'),
          findsOneWidget);
    });

    testWidgets(
        'allows selecting Maharashtra jurisdiction and topic dropdowns and renders without overflow on 360px mobile width',
        (WidgetTester tester) async {
      tester.view.physicalSize = const Size(360, 800);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      final repository = _FakeSafePathRepository()
        ..nextResult = LegalNavigatorResult.fromJson(<String, dynamic>{
          'query': 'What should I preserve?',
          'triage': <String, dynamic>{
            'blocked': false,
            'decision': 'allow',
          },
          'answer': <String, dynamic>{
            'status': 'general_safety_guidance',
            'answer_type': 'general_safety_guidance',
            'text': 'Save messages and secure your account.',
            'evidence_preservation': <String>[
              'Export chat logs with visible timestamps and sender handles.',
            ],
            'claims': <dynamic>[],
          },
          'citations': <dynamic>[],
          'retrieval': <String, dynamic>{'status': 'no_matches'},
          'warnings': <String>['No official statutory chunk matched.'],
        });
      final controller = _unlockedController(repository);

      await tester.pumpWidget(_wrapSafePath(controller));

      // Verify jurisdiction dropdown includes Maharashtra (India) and can be selected.
      final jurisdictionDropdown = find.text('India');
      await tester.ensureVisible(jurisdictionDropdown);
      await tester.pumpAndSettle();
      await tester.tap(jurisdictionDropdown);
      await tester.pumpAndSettle();
      expect(find.text('Maharashtra (India)').last, findsOneWidget);
      await tester.tap(find.text('Maharashtra (India)').last);
      await tester.pumpAndSettle();

      // Verify topic dropdown includes new topics and can be selected.
      final topicDropdown = find.text('Auto-detect');
      await tester.ensureVisible(topicDropdown);
      await tester.pumpAndSettle();
      await tester.tap(topicDropdown);
      await tester.pumpAndSettle();
      final fakeProfileItem = find.text('Impersonation & fake profiles').last;
      await tester.ensureVisible(fakeProfileItem);
      await tester.tap(fakeProfileItem);
      await tester.pumpAndSettle();

      await tester.enterText(
        find.byType(TextField),
        'How do I preserve fake profile evidence in Mumbai?',
      );
      await tester.pump();

      final submit = find.text('Explore guidance');
      await tester.scrollUntilVisible(
        submit,
        150,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.ensureVisible(submit);
      await tester.pumpAndSettle();
      await tester.tap(submit);
      await tester.pumpAndSettle();

      expect(repository.requests, hasLength(1));
      expect(repository.requests.single['jurisdiction'], 'Maharashtra (India)');
      expect(
        repository.requests.single['topic'],
        'Impersonation & fake profiles',
      );

      await tester.scrollUntilVisible(
        find.text('Evidence preservation'),
        150,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text('GENERAL SAFETY GUIDANCE'), findsOneWidget);
      expect(find.text('Evidence preservation'), findsOneWidget);
      expect(
        find.text(
            'Export chat logs with visible timestamps and sender handles.'),
        findsOneWidget,
      );
      expect(tester.takeException(), isNull);
    });

    testWidgets(
        'renders RETRIEVED PASSAGES instead of NO SUPPORTING SOURCES on citation_audit_failed or provider_error when citations are present',
        (WidgetTester tester) async {
      for (final failureStatus in <String>[
        'citation_audit_failed',
        'provider_error',
        'invalid_provider_output',
      ]) {
        final repository = _FakeSafePathRepository()
          ..nextResult = LegalNavigatorResult.fromJson(<String, dynamic>{
            'query': 'What does Section 66E say?',
            'triage': <String, dynamic>{
              'blocked': false,
              'decision': 'allow',
            },
            'answer': <String, dynamic>{
              'status': failureStatus,
              'answer_type': 'abstention',
              'text': null,
              'summary': null,
              'important_limitations': <String>[
                'Generated summary withheld pending verification.',
              ],
              'claims': <dynamic>[],
            },
            'citations': <dynamic>[
              <String, dynamic>{
                'citation_id': 'C1',
                'chunk_id': 'chunk-66e',
                'source_id': 'src-it-act',
                'source_kind': 'approved_knowledge',
                'source_tier': 'curated_official',
                'verification_status': 'approved_corpus',
                'approval_status': 'approved',
                'source_quality': 'official_primary',
                'title': 'Information Technology Act, 2000',
                'section': 'Section 66E',
                'source_url':
                    'https://www.indiacode.nic.in/handle/123456789/1999',
                'publisher': 'India Code',
                'quote': 'Punishment for violation of privacy.',
              },
            ],
            'retrieval': <String, dynamic>{
              'status': 'hybrid_rrf',
              'count': 1,
              'sufficiency_status': 'sufficient',
            },
            'warnings': <String>[
              'Answer generation failed checks; retrieved passages shown for review.',
            ],
          });
        final controller = _unlockedController(repository);

        await tester.pumpWidget(
          KeyedSubtree(
            key: ValueKey<String>(failureStatus),
            child: _wrapSafePath(controller),
          ),
        );
        await tester.enterText(
          find.byType(TextField),
          'What does Section 66E say?',
        );
        await tester.pump();
        await tester.tap(find.text('Explore guidance'));
        await tester.pumpAndSettle();

        final listView = find.byType(Scrollable).first;
        await tester.scrollUntilVisible(
          find.text('RETRIEVED PASSAGES'),
          200,
          scrollable: listView,
        );

        expect(find.text('RETRIEVED PASSAGES'), findsOneWidget);
        expect(find.text('Retrieved passages for review'), findsOneWidget);
        expect(find.text('NO SUPPORTING SOURCES'), findsNothing);
        expect(
          find.text(
            'Answer generation is unavailable or returned without valid source references. Review the retrieved passages below.',
          ),
          findsOneWidget,
        );

        await tester.scrollUntilVisible(
          find.text('External sources consulted'),
          200,
          scrollable: listView,
        );
        expect(find.text('External sources consulted'), findsOneWidget);
        expect(find.text('Information Technology Act, 2000'), findsOneWidget);
        expect(
          find.text('Punishment for violation of privacy.'),
          findsOneWidget,
        );
        expect(
          find.text(
            'Answer generation failed checks; retrieved passages shown for review.',
          ),
          findsOneWidget,
        );
      }
    });
  });
}
