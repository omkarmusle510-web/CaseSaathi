import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../models.dart';
import '../session_controller.dart';
import '../theme.dart';
import '../widgets.dart';

typedef SafePathUrlLauncher = Future<bool> Function(Uri uri);

class SafePathScreen extends StatefulWidget {
  const SafePathScreen({
    super.key,
    required this.controller,
    this.onLaunchUrl,
  });

  final ZenomController controller;
  final SafePathUrlLauncher? onLaunchUrl;

  static const String defaultJurisdiction = 'India';
  static const String defaultTopic = 'Auto-detect';

  static const List<String> jurisdictionOptions = <String>[
    'India',
    'Maharashtra (India)',
    'Not sure yet',
    'Other / outside India',
  ];

  static const List<String> topicOptions = <String>[
    'Auto-detect',
    'Online harassment',
    'Impersonation & fake profiles',
    'Threats, stalking & blackmail',
    'Non-consensual intimate images',
    'Reporting options',
    'Preserving records',
    'Privacy & account security',
    'Child safety',
    'Applicable Indian laws',
  ];

  @override
  State<SafePathScreen> createState() => _SafePathScreenState();
}

class _SafePathScreenState extends State<SafePathScreen> {
  final _questionController = TextEditingController();
  String _jurisdiction = SafePathScreen.defaultJurisdiction;
  String _topic = SafePathScreen.defaultTopic;
  LegalNavigatorResult? _result;
  String? _error;
  bool _busy = false;

  @override
  void dispose() {
    _questionController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final canOperate = widget.controller.canOperate;
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 20, 16, 32),
      children: <Widget>[
        const Eyebrow('04 / INFORMATION & OPTIONS'),
        Text(
          'CaseSaathi SafePath',
          style: Theme.of(context)
              .textTheme
              .headlineSmall
              ?.copyWith(fontWeight: FontWeight.w600, letterSpacing: -0.8),
        ),
        const SizedBox(height: 8),
        const Text(
          'A focused place to explore general information and possible next steps, with uncertainty made visible and sources kept close to the answer.',
          style: TextStyle(color: ZenomColors.muted, fontSize: 13, height: 1.6),
        ),
        const SizedBox(height: 19),
        ZenomPanel(
          title: 'What would you like to understand?',
          trailing: const Icon(
            Icons.shield_outlined,
            color: ZenomColors.accent,
            size: 20,
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              const Text(
                'Ask about Indian cybercrime, harassment, stalking, impersonation, reporting, privacy, or preserving digital evidence.',
                style: TextStyle(
                  color: ZenomColors.muted,
                  fontSize: 11,
                  height: 1.55,
                ),
              ),
              const SizedBox(height: 14),
              FieldLabel(
                label: 'Your question or situation',
                hint:
                    'Avoid passwords, account access codes, or unnecessary personal identifiers. This is not a legal determination.',
                child: TextField(
                  controller: _questionController,
                  enabled: canOperate && !_busy,
                  onChanged: (_) => setState(() {}),
                  minLines: 4,
                  maxLines: 7,
                  textCapitalization: TextCapitalization.sentences,
                  decoration: const InputDecoration(
                    hintText:
                        'For example: What are my rights if someone creates a fake profile using my photographs?',
                  ),
                ),
              ),
              LayoutBuilder(
                builder: (context, constraints) {
                  final jurisdiction = _selectField(
                    'Jurisdiction (if relevant)',
                    _jurisdiction,
                    SafePathScreen.jurisdictionOptions,
                    (value) => setState(
                      () => _jurisdiction =
                          value ?? SafePathScreen.defaultJurisdiction,
                    ),
                  );
                  final topic = _selectField(
                    'Topic (optional)',
                    _topic,
                    SafePathScreen.topicOptions,
                    (value) => setState(
                      () => _topic = value ?? SafePathScreen.defaultTopic,
                    ),
                  );
                  if (constraints.maxWidth < 450) {
                    return Column(children: <Widget>[jurisdiction, topic]);
                  }
                  return Row(
                    children: <Widget>[
                      Expanded(child: jurisdiction),
                      const SizedBox(width: 10),
                      Expanded(child: topic),
                    ],
                  );
                },
              ),
              const SizedBox(height: 2),
              SizedBox(
                width: double.infinity,
                child: ElevatedButton.icon(
                  onPressed: !canOperate ||
                          _busy ||
                          _questionController.text.trim().isEmpty
                      ? null
                      : _submit,
                  icon: _busy
                      ? const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: Colors.white,
                          ),
                        )
                      : const Icon(Icons.arrow_forward, size: 16),
                  label: Text(
                    _busy ? 'Retrieving trusted sources…' : 'Explore guidance',
                  ),
                ),
              ),
              const SizedBox(height: 12),
              Wrap(
                spacing: 7,
                runSpacing: 7,
                children: <Widget>[
                  _topicButton(
                    'Preserving messages',
                    'How can I preserve original messages and screenshots?',
                  ),
                  _topicButton(
                    'Reporting options',
                    'What information should I keep before considering a report?',
                  ),
                  _topicButton(
                    'Account security',
                    'What privacy and account security steps should I review?',
                  ),
                ],
              ),
            ],
          ),
        ),
        if (_busy) ...<Widget>[
          const SizedBox(height: 14),
          const ZenomPanel(
            eyebrow: 'SEARCHING SOURCES',
            title: 'Checking legal and safety sources',
            child: LoadingState(
              message:
                  'Searching approved legal sources and verifying references…',
            ),
          ),
        ],
        if (!_busy && _error != null) ...<Widget>[
          const SizedBox(height: 14),
          ZenomPanel(
            eyebrow: 'RETRIEVAL UNAVAILABLE',
            title: 'Sources could not be retrieved',
            child: ErrorState(
              message: _error!,
              onRetry: _questionController.text.trim().isEmpty ? null : _submit,
            ),
          ),
        ],
        if (!_busy && _result != null) ...<Widget>[
          const SizedBox(height: 14),
          _AnswerPanel(
            result: _result!,
            canSubmitFollowUp: canOperate && !_busy,
            onFollowUpTap: _submitFollowUp,
            onOpenUrl: _openSourceUrl,
          ),
        ],
        const SizedBox(height: 14),
        const ZenomPanel(
          eyebrow: 'SAFETY BOUNDARIES',
          title: 'General information, not a legal determination',
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Text(
                'CaseSaathi SafePath does not determine whether anyone committed an offence, does not guarantee an outcome, and does not submit a complaint for you.',
                style: TextStyle(
                  color: ZenomColors.muted,
                  fontSize: 11,
                  height: 1.6,
                ),
              ),
              SizedBox(height: 11),
              Text(
                'If there is immediate danger, contact local emergency services. In India, 112 is the official emergency response number.',
                style: TextStyle(
                  color: ZenomColors.inkSecondary,
                  fontSize: 11,
                  height: 1.6,
                ),
              ),
              SizedBox(height: 11),
              Text(
                'Retrieved passages and user-submitted evidence are untrusted data. Review source dates, jurisdiction, uncertainty, and conflicts yourself.',
                style: TextStyle(
                  color: ZenomColors.muted,
                  fontSize: 11,
                  height: 1.6,
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _selectField(
    String label,
    String value,
    List<String> options,
    ValueChanged<String?> onChanged,
  ) {
    return FieldLabel(
      label: label,
      child: DropdownButtonFormField<String>(
        initialValue: value,
        isExpanded: true,
        items: options
            .map(
              (item) => DropdownMenuItem<String>(
                value: item,
                child: Text(item, overflow: TextOverflow.ellipsis),
              ),
            )
            .toList(),
        onChanged: _busy || !widget.controller.canOperate ? null : onChanged,
      ),
    );
  }

  Widget _topicButton(String label, String question) {
    return OutlinedButton(
      onPressed: _busy || !widget.controller.canOperate
          ? null
          : () => setState(() {
                _questionController.text = question;
              }),
      child: Text(label),
    );
  }

  Future<void> _submitFollowUp(String question) async {
    final trimmed = question.trim();
    if (trimmed.isEmpty || _busy || !widget.controller.canOperate) return;
    setState(() {
      _questionController.text = trimmed;
    });
    await _submit();
  }

  Future<void> _openSourceUrl(String rawUrl) async {
    final uri = Uri.tryParse(rawUrl.trim());
    if (uri == null || (uri.scheme != 'https' && uri.scheme != 'http')) {
      _showLinkError(
          'Source link is unavailable or uses an unsupported scheme.');
      return;
    }
    try {
      final launcher = widget.onLaunchUrl ??
          (Uri target) => launchUrl(
                target,
                mode: LaunchMode.externalApplication,
              );
      final opened =
          await widget.controller.runExternalInteraction(() => launcher(uri));
      if (!opened && mounted) {
        _showLinkError('Could not open the source link on this device.');
      }
    } catch (_) {
      if (mounted) {
        _showLinkError('Could not open the source link on this device.');
      }
    }
  }

  void _showLinkError(String message) {
    if (!mounted) return;
    final messenger = ScaffoldMessenger.maybeOf(context);
    messenger?.showSnackBar(SnackBar(content: Text(message)));
  }

  Future<void> _submit() async {
    final query = _questionController.text.trim();
    if (query.isEmpty) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final result = await widget.controller.repository.askLegalNavigator(
        query: query,
        jurisdiction: _jurisdiction,
        topic: _topic == SafePathScreen.defaultTopic ? null : _topic,
      );
      if (mounted) {
        setState(() => _result = result);
      }
    } catch (error) {
      if (mounted) {
        setState(() {
          _result = null;
          _error = error.toString().replaceFirst(RegExp(r'^Exception:\s*'), '');
        });
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }
}

enum _SourceTier {
  curatedOfficial,
  liveOfficial,
  secondaryContext,
  internalGuidance,
}

class _ConsultedSource {
  const _ConsultedSource({
    required this.sourceId,
    required this.title,
    required this.publisher,
    required this.sourceUrl,
    required this.tier,
    required this.verificationStatus,
    this.citationId,
    this.section,
    this.page,
    this.canonicalUrl,
    this.publicationDate,
    this.retrievedAt,
    this.approvalStatus,
    this.excerpt,
  });

  final String sourceId;
  final String? citationId;
  final String title;
  final String publisher;
  final String? section;
  final String? page;
  final String sourceUrl;
  final String? canonicalUrl;
  final String? publicationDate;
  final String? retrievedAt;
  final _SourceTier tier;
  final String? verificationStatus;
  final String? approvalStatus;
  final String? excerpt;

  String get effectiveUrl => sourceUrl.trim().isNotEmpty
      ? sourceUrl.trim()
      : (canonicalUrl?.trim() ?? '');

  bool get hasOpenableUrl {
    final uri = Uri.tryParse(effectiveUrl);
    return uri != null && (uri.scheme == 'https' || uri.scheme == 'http');
  }
}

class _AnswerPanel extends StatelessWidget {
  const _AnswerPanel({
    required this.result,
    required this.canSubmitFollowUp,
    required this.onFollowUpTap,
    required this.onOpenUrl,
  });

  final LegalNavigatorResult result;
  final bool canSubmitFollowUp;
  final ValueChanged<String> onFollowUpTap;
  final ValueChanged<String> onOpenUrl;

  @override
  Widget build(BuildContext context) {
    final answer = result.answer;
    final byChunkId = <String, LegalCitation>{
      for (final citation in result.citations)
        if (citation.chunkId.isNotEmpty) citation.chunkId: citation,
    };
    final byCitationId = <String, LegalCitation>{
      for (final citation in result.citations)
        if (citation.citationId.isNotEmpty) citation.citationId: citation,
    };

    final followUps = _collectFollowUps(result);
    final consultedGroups = _buildConsultedGroups(result);

    final isUrgent = result.triage.blocked ||
        answer.status == 'blocked' ||
        answer.answerType == 'urgent_handoff';
    if (isUrgent) {
      return _buildUrgentPanel(
        context,
        followUps: followUps,
        consultedGroups: consultedGroups,
        byChunkId: byChunkId,
        byCitationId: byCitationId,
      );
    }

    final isGeneralGuidance = answer.status == 'general_safety_guidance' ||
        answer.answerType == 'general_safety_guidance';
    final isAbstention = !isGeneralGuidance &&
        (answer.status == 'no_supporting_sources' ||
            answer.status == 'abstention' ||
            (answer.answerType == 'abstention' && result.citations.isEmpty) ||
            (result.retrieval.status == 'no_matches' &&
                result.citations.isEmpty &&
                !answer.hasStructuredSections));

    if (isAbstention) {
      return _buildAbstentionPanel(
        context,
        followUps: followUps,
        consultedGroups: consultedGroups,
        byChunkId: byChunkId,
        byCitationId: byCitationId,
      );
    }

    final eyebrow = isGeneralGuidance
        ? 'GENERAL SAFETY GUIDANCE'
        : (answer.status == 'grounded'
            ? 'SOURCE-LED GUIDANCE'
            : 'RETRIEVED PASSAGES');
    final title = isGeneralGuidance
        ? 'General safety guidance (no legal claims)'
        : (answer.status == 'grounded'
            ? 'General information for review'
            : 'Retrieved passages for review');

    final summaryText = answer.summary ?? answer.text;

    return ZenomPanel(
      eyebrow: eyebrow,
      title: title,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          _ClassificationHeader(
            classification: result.classification,
            retrieval: result.retrieval,
            answerType: answer.answerType,
          ),
          if (isGeneralGuidance)
            const ZenomNotice(
              message:
                  'No supporting primary legal passage matched this question, so no legal claims were generated. General safety steps are shown below.',
              type: NoticeType.info,
            ),
          ..._safetyAndTriageNotices(result),
          if (summaryText != null)
            _StructuredSectionCard(
              title: 'Summary',
              icon: Icons.summarize_outlined,
              child: Text(
                summaryText,
                style: const TextStyle(
                  color: ZenomColors.inkSecondary,
                  fontSize: 12,
                  height: 1.65,
                ),
              ),
            )
          else
            const ZenomNotice(
              message:
                  'Answer generation is unavailable or returned without valid source references. Review the retrieved passages below.',
              type: NoticeType.info,
            ),
          ..._structuredSections(
            byChunkId: byChunkId,
            byCitationId: byCitationId,
          ),
          if (answer.claims.isNotEmpty) ...<Widget>[
            const SizedBox(height: 12),
            const _SectionHeading(
              title: 'Claims and sources',
              icon: Icons.fact_check_outlined,
            ),
            const SizedBox(height: 8),
            ...answer.claims.map(
              (claim) => _ClaimCard(
                claim: claim,
                citations: _resolveCitations(
                  <String>[...claim.citationIds, ...claim.citationChunkIds],
                  byChunkId: byChunkId,
                  byCitationId: byCitationId,
                ),
                unmatchedIds: _unmatchedIds(
                  <String>[...claim.citationIds, ...claim.citationChunkIds],
                  byChunkId: byChunkId,
                  byCitationId: byCitationId,
                ),
                onOpenUrl: onOpenUrl,
              ),
            ),
          ],
          if (followUps.isNotEmpty)
            _FollowUpSection(
              questions: followUps,
              enabled: canSubmitFollowUp,
              onTap: onFollowUpTap,
            ),
          if (result.warnings.isNotEmpty)
            _WarningsSection(warnings: result.warnings),
          if (consultedGroups.isNotEmpty)
            _ConsultedSourcesSection(
              groups: consultedGroups,
              onOpenUrl: onOpenUrl,
            ),
        ],
      ),
    );
  }

  Widget _buildUrgentPanel(
    BuildContext context, {
    required List<String> followUps,
    required Map<_SourceTier, List<_ConsultedSource>> consultedGroups,
    required Map<String, LegalCitation> byChunkId,
    required Map<String, LegalCitation> byCitationId,
  }) {
    final primaryMessage = result.safetyNotice ??
        result.triage.message ??
        'If there is immediate danger, contact local emergency services. In India, 112 is the official emergency response number.';
    final secondaryTriage = result.safetyNotice != null &&
            result.triage.message != null &&
            result.triage.message != result.safetyNotice
        ? result.triage.message
        : null;
    final guidanceText = result.answer.summary ?? result.answer.text;

    return ZenomPanel(
      eyebrow: 'URGENT HANDOFF',
      title: 'Contact local emergency services',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          ZenomNotice(
            message: primaryMessage,
            type: NoticeType.warning,
            icon: Icons.warning_amber_rounded,
          ),
          if (secondaryTriage != null)
            ZenomNotice(message: secondaryTriage, type: NoticeType.warning),
          if (guidanceText != null)
            _StructuredSectionCard(
              title: 'Immediate guidance',
              icon: Icons.health_and_safety_outlined,
              tint: ZenomColors.amberSoft,
              borderColor: const Color(0xFFE8E0C8),
              child: Text(
                guidanceText,
                style: const TextStyle(
                  color: ZenomColors.inkSecondary,
                  fontSize: 12,
                  height: 1.65,
                ),
              ),
            ),
          ..._structuredSections(
            byChunkId: byChunkId,
            byCitationId: byCitationId,
          ),
          if (followUps.isNotEmpty)
            _FollowUpSection(
              questions: followUps,
              enabled: canSubmitFollowUp,
              onTap: onFollowUpTap,
            ),
          if (result.warnings.isNotEmpty)
            _WarningsSection(warnings: result.warnings),
          if (consultedGroups.isNotEmpty)
            _ConsultedSourcesSection(
              groups: consultedGroups,
              onOpenUrl: onOpenUrl,
            ),
        ],
      ),
    );
  }

  Widget _buildAbstentionPanel(
    BuildContext context, {
    required List<String> followUps,
    required Map<_SourceTier, List<_ConsultedSource>> consultedGroups,
    required Map<String, LegalCitation> byChunkId,
    required Map<String, LegalCitation> byCitationId,
  }) {
    final abstentionText = result.answer.summary ??
        result.answer.text ??
        'No supporting passage was returned for this question. Try a narrower question or verify with an appropriate official source.';
    return ZenomPanel(
      eyebrow: 'NO SUPPORTING SOURCES',
      title: 'The indexed sources do not support an answer',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          _ClassificationHeader(
            classification: result.classification,
            retrieval: result.retrieval,
            answerType: result.answer.answerType,
          ),
          ..._safetyAndTriageNotices(result),
          Text(
            abstentionText,
            style: const TextStyle(
              color: ZenomColors.muted,
              fontSize: 12,
              height: 1.6,
            ),
          ),
          ..._structuredSections(
            byChunkId: byChunkId,
            byCitationId: byCitationId,
          ),
          if (followUps.isNotEmpty)
            _FollowUpSection(
              questions: followUps,
              enabled: canSubmitFollowUp,
              onTap: onFollowUpTap,
            ),
          if (result.warnings.isNotEmpty)
            _WarningsSection(warnings: result.warnings),
          if (consultedGroups.isNotEmpty)
            _ConsultedSourcesSection(
              groups: consultedGroups,
              onOpenUrl: onOpenUrl,
            ),
        ],
      ),
    );
  }

  List<Widget> _safetyAndTriageNotices(LegalNavigatorResult result) {
    final notices = <Widget>[];
    if (result.safetyNotice != null) {
      notices.add(
        ZenomNotice(
          message: result.safetyNotice!,
          type: NoticeType.warning,
        ),
      );
    }
    if (result.triage.message != null &&
        result.triage.message != result.safetyNotice) {
      notices.add(
        ZenomNotice(
          message: result.triage.message!,
          type: NoticeType.warning,
        ),
      );
    }
    return notices;
  }

  List<Widget> _structuredSections({
    required Map<String, LegalCitation> byChunkId,
    required Map<String, LegalCitation> byCitationId,
  }) {
    final answer = result.answer;
    return <Widget>[
      if (answer.immediateSafety.isNotEmpty)
        _BulletSectionCard(
          title: 'Immediate safety steps',
          icon: Icons.health_and_safety_outlined,
          items: answer.immediateSafety,
          tint: ZenomColors.amberSoft,
          borderColor: const Color(0xFFE8E0C8),
        ),
      if (answer.legalFramework.isNotEmpty ||
          answer.applicableProvisions.isNotEmpty)
        _StructuredSectionCard(
          title: 'Legal framework & applicable provisions',
          icon: Icons.gavel_outlined,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              if (answer.legalFramework.isNotEmpty)
                _BulletList(items: answer.legalFramework),
              if (answer.legalFramework.isNotEmpty &&
                  answer.applicableProvisions.isNotEmpty)
                const SizedBox(height: 10),
              ...answer.applicableProvisions.map(
                (provision) => _ApplicableProvisionCard(
                  provision: provision,
                  citations: _resolveCitations(
                    provision.citationIds,
                    byChunkId: byChunkId,
                    byCitationId: byCitationId,
                  ),
                  unmatchedIds: _unmatchedIds(
                    provision.citationIds,
                    byChunkId: byChunkId,
                    byCitationId: byCitationId,
                  ),
                  onOpenUrl: onOpenUrl,
                ),
              ),
            ],
          ),
        ),
      if (answer.practicalNextSteps.isNotEmpty)
        _BulletSectionCard(
          title: 'Practical next steps',
          icon: Icons.playlist_add_check_outlined,
          items: answer.practicalNextSteps,
          numbered: true,
        ),
      if (answer.reportingOptions.isNotEmpty)
        _BulletSectionCard(
          title: 'Reporting options',
          icon: Icons.campaign_outlined,
          items: answer.reportingOptions,
        ),
      if (answer.evidencePreservation.isNotEmpty)
        _BulletSectionCard(
          title: 'Evidence preservation',
          icon: Icons.folder_copy_outlined,
          items: answer.evidencePreservation,
        ),
      if (answer.importantLimitations.isNotEmpty)
        _BulletSectionCard(
          title: 'Important limitations',
          icon: Icons.info_outline,
          items: answer.importantLimitations,
          tint: ZenomColors.surfaceSoft,
        ),
    ];
  }

  List<String> _collectFollowUps(LegalNavigatorResult result) {
    final seen = <String>{};
    final items = <String>[];
    for (final candidate in <String>[
      ...result.answer.followUpQuestions,
      if (result.followUpQuestion != null) result.followUpQuestion!,
    ]) {
      final trimmed = candidate.trim();
      if (trimmed.isNotEmpty && seen.add(trimmed)) {
        items.add(trimmed);
      }
    }
    return items;
  }

  List<LegalCitation> _resolveCitations(
    List<String> ids, {
    required Map<String, LegalCitation> byChunkId,
    required Map<String, LegalCitation> byCitationId,
  }) {
    final seen = <String>{};
    final resolved = <LegalCitation>[];
    for (final id in ids) {
      final citation = byCitationId[id] ?? byChunkId[id];
      if (citation == null) continue;
      final key = citation.chunkId.isNotEmpty
          ? citation.chunkId
          : '${citation.citationId}:${citation.sourceUrl}';
      if (seen.add(key)) {
        resolved.add(citation);
      }
    }
    return resolved;
  }

  List<String> _unmatchedIds(
    List<String> ids, {
    required Map<String, LegalCitation> byChunkId,
    required Map<String, LegalCitation> byCitationId,
  }) {
    final seen = <String>{};
    final missing = <String>[];
    for (final id in ids) {
      if (byCitationId.containsKey(id) || byChunkId.containsKey(id)) continue;
      if (seen.add(id)) {
        missing.add(id);
      }
    }
    return missing;
  }

  Map<_SourceTier, List<_ConsultedSource>> _buildConsultedGroups(
    LegalNavigatorResult result,
  ) {
    final researchById = <String, ExternalResearchSource>{};
    final researchByUrl = <String, ExternalResearchSource>{};
    for (final source
        in result.research?.sources ?? const <ExternalResearchSource>[]) {
      if (source.sourceId.isNotEmpty) {
        researchById[source.sourceId] = source;
      }
      if (source.effectiveUrl.isNotEmpty) {
        researchByUrl[source.effectiveUrl] = source;
      }
    }

    final seenSourceIds = <String>{};
    final seenUrls = <String>{};
    final items = <_ConsultedSource>[];

    for (final citation in result.citations) {
      final matchedResearch = (citation.sourceId != null
              ? researchById[citation.sourceId!]
              : null) ??
          (citation.effectiveUrl.isNotEmpty
              ? researchByUrl[citation.effectiveUrl]
              : null);

      final tier = _classifyTier(
        sourceTier: citation.sourceTier ?? matchedResearch?.sourceTier,
        sourceCategory:
            citation.sourceCategory ?? matchedResearch?.sourceCategory,
        sourceKind: citation.sourceKind,
        sourceQuality: citation.sourceQuality ?? matchedResearch?.sourceQuality,
        verificationStatus:
            citation.verificationStatus ?? matchedResearch?.verificationStatus,
        documentType: citation.documentType,
        fromResearchOnly: false,
      );

      final sourceId = citation.sourceId ?? matchedResearch?.sourceId ?? '';
      if (sourceId.isNotEmpty) seenSourceIds.add(sourceId);
      final effectiveUrl = citation.effectiveUrl.isNotEmpty
          ? citation.effectiveUrl
          : (matchedResearch?.effectiveUrl ?? '');
      if (effectiveUrl.isNotEmpty) seenUrls.add(effectiveUrl);

      items.add(
        _ConsultedSource(
          sourceId: sourceId.isNotEmpty ? sourceId : citation.chunkId,
          citationId: citation.citationId.isEmpty ? null : citation.citationId,
          title: citation.title,
          publisher: citation.publisher.isNotEmpty
              ? citation.publisher
              : (matchedResearch?.publisher ?? ''),
          section: citation.section,
          page: citation.page,
          sourceUrl: citation.sourceUrl.isNotEmpty
              ? citation.sourceUrl
              : (matchedResearch?.sourceUrl ?? ''),
          canonicalUrl: citation.canonicalUrl ?? matchedResearch?.canonicalUrl,
          publicationDate:
              citation.publicationDate ?? matchedResearch?.publicationDate,
          retrievedAt: citation.retrievedAt ?? matchedResearch?.retrievedAt,
          tier: tier,
          verificationStatus: citation.verificationStatus ??
              matchedResearch?.verificationStatus,
          approvalStatus:
              citation.approvalStatus ?? matchedResearch?.approvalStatus,
          excerpt: citation.quote.isNotEmpty
              ? citation.quote
              : matchedResearch?.excerpt,
        ),
      );
    }

    for (final source
        in result.research?.sources ?? const <ExternalResearchSource>[]) {
      final alreadyIncluded = (source.sourceId.isNotEmpty &&
              seenSourceIds.contains(source.sourceId)) ||
          (source.effectiveUrl.isNotEmpty &&
              seenUrls.contains(source.effectiveUrl));
      if (alreadyIncluded) continue;

      final tier = _classifyTier(
        sourceTier: source.sourceTier,
        sourceCategory: source.sourceCategory,
        sourceKind: 'question_specific_web',
        sourceQuality: source.sourceQuality,
        verificationStatus: source.verificationStatus,
        documentType: null,
        fromResearchOnly: true,
      );

      items.add(
        _ConsultedSource(
          sourceId: source.sourceId,
          title: source.title,
          publisher: source.publisher,
          sourceUrl: source.sourceUrl,
          canonicalUrl: source.canonicalUrl,
          publicationDate: source.publicationDate,
          retrievedAt: source.retrievedAt,
          tier: tier,
          verificationStatus: source.verificationStatus,
          approvalStatus: source.approvalStatus,
          excerpt: source.excerpt,
        ),
      );
    }

    final grouped = <_SourceTier, List<_ConsultedSource>>{};
    for (final tier in _SourceTier.values) {
      final tierItems =
          items.where((item) => item.tier == tier).toList(growable: false);
      if (tierItems.isNotEmpty) {
        grouped[tier] = tierItems;
      }
    }
    return grouped;
  }

  _SourceTier _classifyTier({
    required String? sourceTier,
    required String? sourceCategory,
    required String? sourceKind,
    required String? sourceQuality,
    required String? verificationStatus,
    required String? documentType,
    required bool fromResearchOnly,
  }) {
    final normalizedTier =
        (sourceTier ?? sourceCategory ?? '').trim().toLowerCase();
    switch (normalizedTier) {
      case 'curated_official':
        return _SourceTier.curatedOfficial;
      case 'live_official':
        return _SourceTier.liveOfficial;
      case 'secondary_context':
        return _SourceTier.secondaryContext;
      case 'internal_guidance':
        return _SourceTier.internalGuidance;
    }

    if (documentType == 'zenom_guidance' ||
        documentType == 'internal_guidance' ||
        verificationStatus == 'verified_internal') {
      return _SourceTier.internalGuidance;
    }
    if (sourceQuality == 'other') {
      return _SourceTier.secondaryContext;
    }
    if (sourceKind == 'question_specific_web' ||
        documentType == 'web_research' ||
        fromResearchOnly) {
      return sourceQuality == 'official_primary' || sourceQuality == null
          ? _SourceTier.liveOfficial
          : _SourceTier.secondaryContext;
    }
    return _SourceTier.curatedOfficial;
  }
}

class _ClassificationHeader extends StatelessWidget {
  const _ClassificationHeader({
    required this.classification,
    required this.retrieval,
    required this.answerType,
  });

  final LegalClassification? classification;
  final LegalRetrieval retrieval;
  final String? answerType;

  @override
  Widget build(BuildContext context) {
    final tags = <Widget>[];
    if (classification != null) {
      if (classification!.jurisdiction.isNotEmpty) {
        tags.add(
          ZenomTag(
            label: classification!.jurisdiction,
            color: ZenomColors.accentDark,
            background: ZenomColors.accentSoft,
          ),
        );
      }
      final categoryLabel = classification!.primaryCategory ??
          (classification!.topic.isNotEmpty ? classification!.topic : null);
      if (categoryLabel != null && categoryLabel.isNotEmpty) {
        tags.add(ZenomTag(label: _humanizeSlug(categoryLabel)));
      }
    }
    if (retrieval.sufficiencyStatus != null &&
        retrieval.sufficiencyStatus != 'sufficient') {
      final label = switch (retrieval.sufficiencyStatus) {
        'partial' => 'Partial evidence',
        'conflicting_or_outdated' => 'Conflicting or outdated sources',
        'insufficient' => 'Insufficient evidence',
        _ => _humanizeSlug(retrieval.sufficiencyStatus!),
      };
      tags.add(
        ZenomTag(
          label: label,
          color: ZenomColors.amber,
          background: ZenomColors.amberSoft,
        ),
      );
    }
    if (tags.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Wrap(spacing: 6, runSpacing: 6, children: tags),
    );
  }
}

class _SectionHeading extends StatelessWidget {
  const _SectionHeading({required this.title, required this.icon});

  final String title;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: <Widget>[
        Icon(icon, size: 15, color: ZenomColors.accentDark),
        const SizedBox(width: 6),
        Expanded(
          child: Text(
            title,
            style: const TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w700,
              color: ZenomColors.ink,
            ),
          ),
        ),
      ],
    );
  }
}

class _StructuredSectionCard extends StatelessWidget {
  const _StructuredSectionCard({
    required this.title,
    required this.icon,
    required this.child,
    this.tint = const Color(0xFFFAFBF8),
    this.borderColor = ZenomColors.line,
  });

  final String title;
  final IconData icon;
  final Widget child;
  final Color tint;
  final Color borderColor;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: tint,
        border: Border.all(color: borderColor),
        borderRadius: BorderRadius.circular(9),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          _SectionHeading(title: title, icon: icon),
          const SizedBox(height: 8),
          child,
        ],
      ),
    );
  }
}

class _BulletSectionCard extends StatelessWidget {
  const _BulletSectionCard({
    required this.title,
    required this.icon,
    required this.items,
    this.numbered = false,
    this.tint = const Color(0xFFFAFBF8),
    this.borderColor = ZenomColors.line,
  });

  final String title;
  final IconData icon;
  final List<String> items;
  final bool numbered;
  final Color tint;
  final Color borderColor;

  @override
  Widget build(BuildContext context) {
    return _StructuredSectionCard(
      title: title,
      icon: icon,
      tint: tint,
      borderColor: borderColor,
      child: _BulletList(items: items, numbered: numbered),
    );
  }
}

class _BulletList extends StatelessWidget {
  const _BulletList({required this.items, this.numbered = false});

  final List<String> items;
  final bool numbered;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: items.asMap().entries.map((entry) {
        final index = entry.key;
        final text = entry.value;
        final prefix = numbered ? '${index + 1}.' : '•';
        return Padding(
          padding: EdgeInsets.only(bottom: index == items.length - 1 ? 0 : 6),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              SizedBox(
                width: numbered ? 18 : 12,
                child: Text(
                  prefix,
                  style: const TextStyle(
                    color: ZenomColors.accentDark,
                    fontSize: 11,
                    fontWeight: FontWeight.w700,
                    height: 1.55,
                  ),
                ),
              ),
              Expanded(
                child: Text(
                  text,
                  style: const TextStyle(
                    color: ZenomColors.inkSecondary,
                    fontSize: 11,
                    height: 1.6,
                  ),
                ),
              ),
            ],
          ),
        );
      }).toList(),
    );
  }
}

class _ApplicableProvisionCard extends StatelessWidget {
  const _ApplicableProvisionCard({
    required this.provision,
    required this.citations,
    required this.unmatchedIds,
    required this.onOpenUrl,
  });

  final ApplicableProvision provision;
  final List<LegalCitation> citations;
  final List<String> unmatchedIds;
  final ValueChanged<String> onOpenUrl;

  @override
  Widget build(BuildContext context) {
    final statusStyle = provision.commencementStatus != null
        ? _commencementStatusStyle(provision.commencementStatus!)
        : null;

    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: ZenomColors.surface,
        border: Border.all(color: ZenomColors.line),
        borderRadius: BorderRadius.circular(8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Wrap(
            spacing: 6,
            runSpacing: 5,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: <Widget>[
              Text(
                '${provision.act} · ${provision.provision}',
                style: const TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.w700,
                  color: ZenomColors.ink,
                ),
              ),
              if (statusStyle != null)
                ZenomTag(
                  label: statusStyle.label,
                  color: statusStyle.color,
                  background: statusStyle.background,
                ),
            ],
          ),
          if (provision.summary.isNotEmpty) ...<Widget>[
            const SizedBox(height: 6),
            Text(
              provision.summary,
              style: const TextStyle(
                color: ZenomColors.inkSecondary,
                fontSize: 11,
                height: 1.55,
              ),
            ),
          ],
          if (citations.isNotEmpty || unmatchedIds.isNotEmpty) ...<Widget>[
            const SizedBox(height: 7),
            Wrap(
              spacing: 6,
              runSpacing: 5,
              children: <Widget>[
                ...citations.map(
                  (citation) => _CitationBadge(
                    citation: citation,
                    onOpenUrl: onOpenUrl,
                  ),
                ),
                ...unmatchedIds.map((id) => ZenomTag(label: id)),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

class _ClaimCard extends StatelessWidget {
  const _ClaimCard({
    required this.claim,
    required this.citations,
    required this.unmatchedIds,
    required this.onOpenUrl,
  });

  final LegalClaim claim;
  final List<LegalCitation> citations;
  final List<String> unmatchedIds;
  final ValueChanged<String> onOpenUrl;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: 9),
      padding: const EdgeInsets.all(11),
      decoration: BoxDecoration(
        color: const Color(0xFFFAFBF8),
        border: Border.all(color: ZenomColors.line),
        borderRadius: BorderRadius.circular(8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Text(
            claim.text,
            style: const TextStyle(
              color: Color(0xFF515B51),
              fontSize: 11,
              height: 1.7,
            ),
          ),
          if (citations.isNotEmpty || unmatchedIds.isNotEmpty) ...<Widget>[
            const SizedBox(height: 7),
            Wrap(
              spacing: 6,
              runSpacing: 5,
              children: <Widget>[
                ...citations.map(
                  (citation) => _CitationBadge(
                    citation: citation,
                    onOpenUrl: onOpenUrl,
                  ),
                ),
                ...unmatchedIds.map((id) => ZenomTag(label: id)),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

class _CitationBadge extends StatelessWidget {
  const _CitationBadge({
    required this.citation,
    required this.onOpenUrl,
  });

  final LegalCitation citation;
  final ValueChanged<String> onOpenUrl;

  @override
  Widget build(BuildContext context) {
    final url = citation.effectiveUrl;
    final prefix =
        citation.citationId.isNotEmpty ? '${citation.citationId} · ' : '';
    final label = '$prefix${citation.title}';
    final uri = Uri.tryParse(url);
    final openable =
        uri != null && (uri.scheme == 'https' || uri.scheme == 'http');
    if (!openable) {
      return ZenomTag(label: label);
    }
    return InkWell(
      onTap: () => onOpenUrl(url),
      borderRadius: BorderRadius.circular(5),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 4),
        decoration: BoxDecoration(
          color: ZenomColors.accentSoft,
          borderRadius: BorderRadius.circular(5),
          border: Border.all(color: const Color(0xFFCFE0D3)),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            const Icon(
              Icons.open_in_new,
              size: 11,
              color: ZenomColors.accentDark,
            ),
            const SizedBox(width: 4),
            Flexible(
              child: Text(
                label,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(
                  color: ZenomColors.accentDark,
                  fontSize: 10,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _FollowUpSection extends StatelessWidget {
  const _FollowUpSection({
    required this.questions,
    required this.enabled,
    required this.onTap,
  });

  final List<String> questions;
  final bool enabled;
  final ValueChanged<String> onTap;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          const _SectionHeading(
            title: 'Follow-up questions',
            icon: Icons.chat_bubble_outline,
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 7,
            runSpacing: 7,
            children: questions
                .map(
                  (question) => ActionChip(
                    avatar: const Icon(
                      Icons.north_east,
                      size: 13,
                      color: ZenomColors.accentDark,
                    ),
                    label: Text(
                      question,
                      style: const TextStyle(
                        fontSize: 11,
                        color: ZenomColors.inkSecondary,
                      ),
                    ),
                    backgroundColor: ZenomColors.surface,
                    side: const BorderSide(color: ZenomColors.lineStrong),
                    onPressed: enabled ? () => onTap(question) : null,
                  ),
                )
                .toList(),
          ),
        ],
      ),
    );
  }
}

class _WarningsSection extends StatelessWidget {
  const _WarningsSection({required this.warnings});

  final List<String> warnings;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          const _SectionHeading(
            title: 'Warnings & retrieval notices',
            icon: Icons.warning_amber_outlined,
          ),
          const SizedBox(height: 8),
          ...warnings.map(
            (warning) => Container(
              width: double.infinity,
              margin: const EdgeInsets.only(bottom: 7),
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
              decoration: BoxDecoration(
                color: ZenomColors.amberSoft,
                border: Border.all(color: const Color(0xFFE8E0C8)),
                borderRadius: BorderRadius.circular(8),
              ),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  const Icon(
                    Icons.warning_amber_outlined,
                    size: 15,
                    color: ZenomColors.amber,
                  ),
                  const SizedBox(width: 7),
                  Expanded(
                    child: Text(
                      warning,
                      style: const TextStyle(
                        color: ZenomColors.amber,
                        fontSize: 11,
                        height: 1.5,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _ConsultedSourcesSection extends StatelessWidget {
  const _ConsultedSourcesSection({
    required this.groups,
    required this.onOpenUrl,
  });

  final Map<_SourceTier, List<_ConsultedSource>> groups;
  final ValueChanged<String> onOpenUrl;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          const Divider(height: 18),
          const _SectionHeading(
            title: 'External sources consulted',
            icon: Icons.library_books_outlined,
          ),
          const SizedBox(height: 4),
          const Text(
            'Sources are separated by authority and verification level. Live official pages are provisional; secondary references are contextual only.',
            style: TextStyle(
              color: ZenomColors.muted,
              fontSize: 10,
              height: 1.5,
            ),
          ),
          const SizedBox(height: 12),
          ...groups.entries.map((entry) {
            final tierMeta = _tierMeta(entry.key);
            return Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  Wrap(
                    spacing: 6,
                    runSpacing: 5,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: <Widget>[
                      Text(
                        tierMeta.groupTitle,
                        style: const TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w700,
                          color: ZenomColors.ink,
                        ),
                      ),
                      ZenomTag(
                        label: tierMeta.tierLabel,
                        color: tierMeta.color,
                        background: tierMeta.background,
                      ),
                    ],
                  ),
                  const SizedBox(height: 7),
                  ...entry.value.map(
                    (source) => _ConsultedSourceCard(
                      source: source,
                      tierMeta: tierMeta,
                      onOpenUrl: onOpenUrl,
                    ),
                  ),
                ],
              ),
            );
          }),
        ],
      ),
    );
  }
}

class _ConsultedSourceCard extends StatelessWidget {
  const _ConsultedSourceCard({
    required this.source,
    required this.tierMeta,
    required this.onOpenUrl,
  });

  final _ConsultedSource source;
  final ({
    String groupTitle,
    String tierLabel,
    Color color,
    Color background
  }) tierMeta;
  final ValueChanged<String> onOpenUrl;

  @override
  Widget build(BuildContext context) {
    final verification = _verificationBadge(source.verificationStatus);
    final approval = source.approvalStatus != null
        ? _approvalBadge(source.approvalStatus!)
        : null;
    final metaParts = <String>[
      if (source.publisher.isNotEmpty) source.publisher,
      if (source.section != null && source.section!.isNotEmpty) source.section!,
      if (source.page != null && source.page!.isNotEmpty) 'p. ${source.page}',
    ];
    final dateParts = <String>[
      if (source.publicationDate != null)
        'Published: ${_formatSourceDate(source.publicationDate!)}',
      if (source.retrievedAt != null)
        'Retrieved: ${_formatSourceDate(source.retrievedAt!)}',
    ];

    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.all(11),
      decoration: BoxDecoration(
        color: const Color(0xFFFAFBF8),
        border: Border.all(color: ZenomColors.line),
        borderRadius: BorderRadius.circular(8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Wrap(
            spacing: 6,
            runSpacing: 5,
            children: <Widget>[
              if (source.citationId != null)
                ZenomTag(
                  label: source.citationId!,
                  color: ZenomColors.accentDark,
                  background: ZenomColors.accentSoft,
                ),
              ZenomTag(
                label: tierMeta.tierLabel,
                color: tierMeta.color,
                background: tierMeta.background,
              ),
              ZenomTag(
                label: verification.label,
                color: verification.color,
                background: verification.background,
              ),
              if (approval != null)
                ZenomTag(
                  label: approval.label,
                  color: approval.color,
                  background: approval.background,
                ),
            ],
          ),
          const SizedBox(height: 7),
          Text(
            source.title,
            style: const TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w700,
              color: ZenomColors.ink,
            ),
          ),
          if (metaParts.isNotEmpty) ...<Widget>[
            const SizedBox(height: 3),
            Text(
              metaParts.join(' · '),
              style: const TextStyle(color: ZenomColors.muted, fontSize: 10),
            ),
          ],
          if (dateParts.isNotEmpty) ...<Widget>[
            const SizedBox(height: 3),
            Text(
              dateParts.join(' · '),
              style: const TextStyle(color: ZenomColors.muted, fontSize: 10),
            ),
          ],
          if (source.excerpt != null && source.excerpt!.isNotEmpty) ...<Widget>[
            const SizedBox(height: 7),
            Text(
              source.excerpt!,
              style: const TextStyle(
                color: Color(0xFF515B51),
                fontSize: 10,
                height: 1.6,
              ),
            ),
          ],
          const SizedBox(height: 7),
          if (source.hasOpenableUrl)
            InkWell(
              onTap: () => onOpenUrl(source.effectiveUrl),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: <Widget>[
                  const Icon(
                    Icons.open_in_new,
                    size: 12,
                    color: ZenomColors.accent,
                  ),
                  const SizedBox(width: 4),
                  Flexible(
                    child: Text(
                      'Open source · ${_hostLabel(source.effectiveUrl)}',
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        color: ZenomColors.accent,
                        fontSize: 10,
                        fontWeight: FontWeight.w700,
                        decoration: TextDecoration.underline,
                      ),
                    ),
                  ),
                ],
              ),
            )
          else
            const Text(
              'Source URL unavailable',
              style: TextStyle(color: ZenomColors.muted, fontSize: 10),
            ),
        ],
      ),
    );
  }
}

({String groupTitle, String tierLabel, Color color, Color background})
    _tierMeta(_SourceTier tier) {
  return switch (tier) {
    _SourceTier.curatedOfficial => (
        groupTitle: 'Curated official sources',
        tierLabel: 'Curated official',
        color: ZenomColors.green,
        background: const Color(0xFFEDF4ED),
      ),
    _SourceTier.liveOfficial => (
        groupTitle: 'Live official sources',
        tierLabel: 'Provisional / Live-verified',
        color: ZenomColors.amber,
        background: ZenomColors.amberSoft,
      ),
    _SourceTier.secondaryContext => (
        groupTitle: 'Secondary contextual references',
        tierLabel: 'Contextual only / Not primary legal authority',
        color: ZenomColors.red,
        background: ZenomColors.redSoft,
      ),
    _SourceTier.internalGuidance => (
        groupTitle: 'CaseSaathi internal guidance',
        tierLabel: 'Internal guidance / Not legislation',
        color: ZenomColors.inkSecondary,
        background: ZenomColors.surfaceSoft,
      ),
  };
}

({String label, Color color, Color background}) _commencementStatusStyle(
  String status,
) {
  return switch (status.trim().toLowerCase()) {
    'in_force' => (
        label: 'In force',
        color: ZenomColors.green,
        background: const Color(0xFFEDF4ED),
      ),
    'partially_commenced' => (
        label: 'Partially commenced',
        color: ZenomColors.amber,
        background: ZenomColors.amberSoft,
      ),
    'future_commencement' => (
        label: 'Future commencement',
        color: ZenomColors.amber,
        background: ZenomColors.amberSoft,
      ),
    'superseded' => (
        label: 'Superseded',
        color: ZenomColors.red,
        background: ZenomColors.redSoft,
      ),
    'repealed' => (
        label: 'Repealed',
        color: ZenomColors.red,
        background: ZenomColors.redSoft,
      ),
    'guidance_active' => (
        label: 'Active guidance',
        color: ZenomColors.green,
        background: const Color(0xFFEDF4ED),
      ),
    'unknown' => (
        label: 'Commencement unconfirmed',
        color: ZenomColors.muted,
        background: ZenomColors.surfaceSoft,
      ),
    _ => (
        label: _humanizeSlug(status),
        color: ZenomColors.muted,
        background: ZenomColors.surfaceSoft,
      ),
  };
}

({String label, Color color, Color background}) _verificationBadge(
  String? status,
) {
  final normalized = (status ?? '').trim().toLowerCase();
  return switch (normalized) {
    'approved_corpus' => (
        label: 'Verified corpus',
        color: ZenomColors.green,
        background: const Color(0xFFEDF4ED),
      ),
    'verified' => (
        label: 'Live-verified',
        color: ZenomColors.accentDark,
        background: ZenomColors.accentSoft,
      ),
    'verified_internal' => (
        label: 'Verified internal',
        color: ZenomColors.inkSecondary,
        background: ZenomColors.surfaceSoft,
      ),
    'candidate' => (
        label: 'Candidate (unverified)',
        color: ZenomColors.amber,
        background: ZenomColors.amberSoft,
      ),
    'rejected' => (
        label: 'Rejected',
        color: ZenomColors.red,
        background: ZenomColors.redSoft,
      ),
    'unresolved' => (
        label: 'Unresolved',
        color: ZenomColors.amber,
        background: ZenomColors.amberSoft,
      ),
    '' => (
        label: 'Verification unstated',
        color: ZenomColors.muted,
        background: ZenomColors.surfaceSoft,
      ),
    _ => (
        label: _humanizeSlug(normalized),
        color: ZenomColors.muted,
        background: ZenomColors.surfaceSoft,
      ),
  };
}

({String label, Color color, Color background}) _approvalBadge(String status) {
  final normalized = status.trim().toLowerCase();
  return switch (normalized) {
    'approved' => (
        label: 'Approved',
        color: ZenomColors.green,
        background: const Color(0xFFEDF4ED),
      ),
    'pending' => (
        label: 'Pending review',
        color: ZenomColors.amber,
        background: ZenomColors.amberSoft,
      ),
    'rejected' => (
        label: 'Not approved',
        color: ZenomColors.red,
        background: ZenomColors.redSoft,
      ),
    _ => (
        label: _humanizeSlug(normalized),
        color: ZenomColors.muted,
        background: ZenomColors.surfaceSoft,
      ),
  };
}

String _humanizeSlug(String value) {
  final cleaned = value.trim().replaceAll('_', ' ');
  if (cleaned.isEmpty) return '';
  return cleaned[0].toUpperCase() + cleaned.substring(1);
}

String _formatSourceDate(String raw) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty) return '';
  final isoDatePrefix = RegExp(r'^(\d{4}-\d{2}-\d{2})').firstMatch(trimmed);
  if (isoDatePrefix != null && trimmed.contains('T')) {
    return isoDatePrefix.group(1)!;
  }
  return trimmed;
}

String _hostLabel(String url) {
  final uri = Uri.tryParse(url);
  if (uri == null || uri.host.isEmpty) return url;
  return uri.host;
}
