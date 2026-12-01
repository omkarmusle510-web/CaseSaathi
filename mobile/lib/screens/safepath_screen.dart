import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../models.dart';
import '../session_controller.dart';
import '../theme.dart';
import '../widgets.dart';

class SafePathScreen extends StatefulWidget {
  const SafePathScreen({super.key, required this.controller});

  final ZenomController controller;

  @override
  State<SafePathScreen> createState() => _SafePathScreenState();
}

class _SafePathScreenState extends State<SafePathScreen> {
  final _questionController = TextEditingController();
  String _jurisdiction = 'India';
  String _topic = 'Preserving records';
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
        Text('CaseSaathi SafePath',
            style: Theme.of(context)
                .textTheme
                .headlineSmall
                ?.copyWith(fontWeight: FontWeight.w600, letterSpacing: -0.8)),
        const SizedBox(height: 8),
        const Text(
            'A focused place to explore general information and possible next steps, with uncertainty made visible and sources kept close to the answer.',
            style:
                TextStyle(color: ZenomColors.muted, fontSize: 13, height: 1.6)),
        const SizedBox(height: 19),
        ZenomPanel(
          title: 'What would you like to understand?',
          trailing: const Icon(Icons.shield_outlined,
              color: ZenomColors.accent, size: 20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              const Text(
                'Ask about Indian cybercrime, harassment, stalking, reporting, privacy, or preserving digital evidence.',
                style: TextStyle(
                    color: ZenomColors.muted, fontSize: 11, height: 1.55),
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
                        'For example: What details should I keep when documenting repeated unwanted messages?',
                  ),
                ),
              ),
              LayoutBuilder(
                builder: (context, constraints) {
                  final jurisdiction = _selectField(
                    'Jurisdiction (if relevant)',
                    _jurisdiction,
                    const <String>[
                      'India',
                      'Not sure yet',
                      'Other / outside India'
                    ],
                    (value) => setState(() => _jurisdiction = value ?? 'India'),
                  );
                  final topic = _selectField(
                    'Topic',
                    _topic,
                    const <String>[
                      'Preserving records',
                      'Online harassment',
                      'Reporting options',
                      'Privacy and account security'
                    ],
                    (value) =>
                        setState(() => _topic = value ?? 'Preserving records'),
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
                              strokeWidth: 2, color: Colors.white))
                      : const Icon(Icons.arrow_forward, size: 16),
                  label: Text(_busy
                      ? 'Retrieving trusted sources…'
                      : 'Explore guidance'),
                ),
              ),
              const SizedBox(height: 12),
              Wrap(
                spacing: 7,
                runSpacing: 7,
                children: <Widget>[
                  _topicButton('Preserving messages',
                      'How can I preserve original messages and screenshots?'),
                  _topicButton('Reporting options',
                      'What information should I keep before considering a report?'),
                  _topicButton('Account security',
                      'What privacy and account security steps should I review?'),
                ],
              ),
            ],
          ),
        ),
        if (_error != null) ...<Widget>[
          const SizedBox(height: 14),
          ZenomPanel(
              eyebrow: 'RETRIEVAL UNAVAILABLE',
              title: 'Sources could not be retrieved',
              child: ErrorState(
                  message: _error!,
                  onRetry:
                      _questionController.text.trim().isEmpty ? null : _submit))
        ],
        if (_result != null) ...<Widget>[
          const SizedBox(height: 14),
          _AnswerPanel(result: _result!)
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
                        color: ZenomColors.muted, fontSize: 11, height: 1.6)),
                SizedBox(height: 11),
                Text(
                    'If there is immediate danger, contact local emergency services. In India, 112 is the official emergency response number.',
                    style: TextStyle(
                        color: ZenomColors.inkSecondary,
                        fontSize: 11,
                        height: 1.6)),
                SizedBox(height: 11),
                Text(
                    'Retrieved passages and user-submitted evidence are untrusted data. Review source dates, jurisdiction, uncertainty, and conflicts yourself.',
                    style: TextStyle(
                        color: ZenomColors.muted, fontSize: 11, height: 1.6)),
              ]),
        ),
      ],
    );
  }

  Widget _selectField(String label, String value, List<String> options,
      ValueChanged<String?> onChanged) {
    return FieldLabel(
        label: label,
        child: DropdownButtonFormField<String>(
            initialValue: value,
            isExpanded: true,
            items: options
                .map((item) => DropdownMenuItem(
                    value: item,
                    child: Text(item, overflow: TextOverflow.ellipsis)))
                .toList(),
            onChanged:
                _busy || !widget.controller.canOperate ? null : onChanged));
  }

  Widget _topicButton(String label, String question) {
    return OutlinedButton(
        onPressed: _busy || !widget.controller.canOperate
            ? null
            : () => setState(() {
                  _questionController.text = question;
                }),
        child: Text(label));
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
          query: query, jurisdiction: _jurisdiction, topic: _topic);
      if (mounted) setState(() => _result = result);
    } catch (error) {
      if (mounted) {
        setState(() {
          _result = null;
          _error = error.toString().replaceFirst(RegExp(r'^Exception:\s*'), '');
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }
}

class _AnswerPanel extends StatelessWidget {
  const _AnswerPanel({required this.result});

  final LegalNavigatorResult result;

  @override
  Widget build(BuildContext context) {
    if (result.triage.blocked) {
      return ZenomPanel(
          eyebrow: 'URGENT HANDOFF',
          title: 'Contact local emergency services',
          child: ZenomNotice(
              message: result.triage.message ??
                  'If there is immediate danger, contact local emergency services.',
              type: NoticeType.warning));
    }
    if (result.answer.status == 'no_supporting_sources' ||
        result.retrieval.status == 'no_matches') {
      return ZenomPanel(
        eyebrow: 'NO SUPPORTING SOURCES',
        title: 'The indexed sources do not support an answer',
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            const Text(
              'No supporting passage was returned for this question. Try a narrower question or verify with an appropriate official source.',
              style: TextStyle(
                  color: ZenomColors.muted, fontSize: 12, height: 1.6),
            ),
            ...result.warnings.map(
              (warning) => Padding(
                padding: const EdgeInsets.only(top: 9),
                child: Text(warning,
                    style: const TextStyle(
                        color: ZenomColors.amber, fontSize: 11)),
              ),
            ),
          ],
        ),
      );
    }
    final citationMap = <String, LegalCitation>{
      for (final citation in result.citations) citation.chunkId: citation
    };
    return ZenomPanel(
      eyebrow: 'SOURCE-LED GUIDANCE',
      title: result.answer.status == 'grounded'
          ? 'General information for review'
          : 'Retrieved passages for review',
      child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            if (result.triage.message != null)
              ZenomNotice(
                  message: result.triage.message!, type: NoticeType.warning),
            if (result.answer.text != null)
              Text(result.answer.text!,
                  style: const TextStyle(
                      color: Color(0xFF515B51), fontSize: 12, height: 1.8)),
            if (result.answer.text == null)
              const Text(
                  'Answer generation is unavailable or returned without valid source references. Review the retrieved passages below.',
                  style: TextStyle(
                      color: ZenomColors.muted, fontSize: 12, height: 1.6)),
            if (result.answer.claims.isNotEmpty) ...<Widget>[
              const SizedBox(height: 15),
              const Text('Claims and sources',
                  style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
              const SizedBox(height: 8),
              ...result.answer.claims.map(
                  (claim) => _ClaimCard(claim: claim, citations: citationMap)),
            ],
            if (result.citations.isNotEmpty &&
                result.answer.claims.isEmpty) ...<Widget>[
              const SizedBox(height: 15),
              const Text('Retrieved passages',
                  style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
              const SizedBox(height: 8),
              ...result.citations
                  .map((citation) => _CitationCard(citation: citation)),
            ],
            if (result.warnings.isNotEmpty) ...<Widget>[
              const SizedBox(height: 12),
              ...result.warnings.map((warning) => Text(warning,
                  style: const TextStyle(
                      color: ZenomColors.amber, fontSize: 10, height: 1.5))),
            ],
          ]),
    );
  }
}

class _ClaimCard extends StatelessWidget {
  const _ClaimCard({required this.claim, required this.citations});

  final LegalClaim claim;
  final Map<String, LegalCitation> citations;

  @override
  Widget build(BuildContext context) {
    return Container(
        margin: const EdgeInsets.only(bottom: 9),
        padding: const EdgeInsets.all(11),
        decoration: BoxDecoration(
            color: const Color(0xFFFAFBF8),
            border: Border.all(color: ZenomColors.line),
            borderRadius: BorderRadius.circular(8)),
        child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Text(claim.text,
                  style: const TextStyle(
                      color: Color(0xFF515B51), fontSize: 11, height: 1.7)),
              const SizedBox(height: 7),
              Wrap(
                  spacing: 6,
                  runSpacing: 5,
                  children: claim.citationChunkIds.map((id) {
                    final citation = citations[id];
                    return citation == null
                        ? Text(id,
                            style: const TextStyle(
                                color: ZenomColors.muted, fontSize: 9))
                        : _CitationLink(citation: citation);
                  }).toList())
            ]));
  }
}

class _CitationCard extends StatelessWidget {
  const _CitationCard({required this.citation});

  final LegalCitation citation;

  @override
  Widget build(BuildContext context) {
    return Container(
        margin: const EdgeInsets.only(bottom: 9),
        padding: const EdgeInsets.all(11),
        decoration: BoxDecoration(
            color: const Color(0xFFFAFBF8),
            border: Border.all(color: ZenomColors.line),
            borderRadius: BorderRadius.circular(8)),
        child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Text(citation.title,
                  style: const TextStyle(
                      fontSize: 11, fontWeight: FontWeight.w700)),
              const SizedBox(height: 3),
              Text(
                  '${citation.publisher} · ${citation.section}${citation.page == null ? '' : ' · p. ${citation.page}'}',
                  style:
                      const TextStyle(color: ZenomColors.muted, fontSize: 9)),
              const SizedBox(height: 7),
              Text(citation.quote,
                  style: const TextStyle(
                      color: Color(0xFF515B51), fontSize: 10, height: 1.6)),
              const SizedBox(height: 6),
              _CitationLink(citation: citation)
            ]));
  }
}

class _CitationLink extends StatelessWidget {
  const _CitationLink({required this.citation});

  final LegalCitation citation;

  @override
  Widget build(BuildContext context) {
    if (citation.sourceUrl.isEmpty) {
      return Text(citation.citationId,
          style: const TextStyle(color: ZenomColors.muted, fontSize: 9));
    }
    return InkWell(
      onTap: () => launchUrl(Uri.parse(citation.sourceUrl),
          mode: LaunchMode.externalApplication),
      child: Text('${citation.citationId} · Open source',
          style: const TextStyle(
              color: ZenomColors.accent,
              fontSize: 10,
              fontWeight: FontWeight.w700,
              decoration: TextDecoration.underline)),
    );
  }
}
