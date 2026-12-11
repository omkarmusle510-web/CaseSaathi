import 'dart:convert';
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';

import '../models.dart';
import '../session_controller.dart';
import '../theme.dart';
import '../widgets.dart';
import 'app_shell.dart';

class ComplaintScreen extends StatefulWidget {
  const ComplaintScreen({super.key, required this.controller});

  final ZenomController controller;

  @override
  State<ComplaintScreen> createState() => _ComplaintScreenState();
}

class _ComplaintScreenState extends State<ComplaintScreen> {
  final _documentTitle =
      TextEditingController(text: 'Incident record and supporting information');
  final _authorName = TextEditingController();
  final _recipient = TextEditingController();
  final _incidentDates = TextEditingController();
  final _chronology = TextEditingController();
  final _userStatement = TextEditingController();
  String? _loadedCaseId;
  bool _statementLoaded = false;
  Set<String> _selectedEvidenceIds = <String>{};
  bool _exporting = false;

  ZenomController get controller => widget.controller;

  @override
  void initState() {
    super.initState();
    for (final draftController in <TextEditingController>[
      _documentTitle,
      _authorName,
      _recipient,
      _incidentDates,
      _chronology,
      _userStatement,
    ]) {
      draftController.addListener(_draftChanged);
    }
    _userStatement.addListener(_persistStatement);
    _syncCase(controller.selectedCase, controller.workspace);
  }

  @override
  void didUpdateWidget(covariant ComplaintScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    _syncCase(widget.controller.selectedCase, widget.controller.workspace);
  }

  void _draftChanged() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    for (final draftController in <TextEditingController>[
      _documentTitle,
      _authorName,
      _recipient,
      _incidentDates,
      _chronology,
      _userStatement,
    ]) {
      draftController.removeListener(_draftChanged);
    }
    _userStatement.removeListener(_persistStatement);
    _documentTitle.dispose();
    _authorName.dispose();
    _recipient.dispose();
    _incidentDates.dispose();
    _chronology.dispose();
    _userStatement.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final workspace = controller.workspace;
    final selectedCase = controller.selectedCase;
    final incidents = workspace.incidents
        .where((item) => item.caseId == controller.effectiveCaseId)
        .toList();
    final events = workspace.timeline
        .where((item) => item.caseId == controller.effectiveCaseId)
        .toList();
    final evidence = workspace.evidence
        .where((item) =>
            item.caseId == controller.effectiveCaseId &&
            item.storageStatus != 'deleted')
        .toList();
    final flags = _reviewFlags(selectedCase, incidents, events, evidence);
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 20, 16, 32),
      children: <Widget>[
        _header(context),
        CaseContextBar(
            cases: workspace.cases,
            selectedCase: selectedCase,
            onChanged: controller.selectCase,
            onCreateCase: () =>
                AppShellScope.of(context).navigate(AppSection.dashboard)),
        if (selectedCase == null)
          ZenomPanel(
              eyebrow: 'NO CASE',
              title: 'Select a case',
              child: EmptyState(
                  title:
                      'Create a case on Dashboard before drafting a statement.',
                  message:
                      'The draft is built only from records already stored for your account.',
                  action: OutlinedButton(
                      onPressed: () => AppShellScope.of(context)
                          .navigate(AppSection.dashboard),
                      child: const Text('Go to Dashboard'))))
        else ...<Widget>[
          const ZenomNotice(
              message:
                  'This document-preparation surface uses only records already stored for your account. It does not decide allegations, add facts, or submit anything to an authority.',
              type: NoticeType.info),
          LayoutBuilder(
            builder: (context, constraints) {
              final editor = _editorPanel(context, evidence);
              final preview = _previewPanel(selectedCase, flags);
              return constraints.maxWidth < 760
                  ? Column(children: <Widget>[
                      editor,
                      const SizedBox(height: 14),
                      preview
                    ])
                  : Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                          Expanded(child: editor),
                          const SizedBox(width: 14),
                          Expanded(child: preview)
                        ]);
            },
          ),
          const SizedBox(height: 14),
          const ZenomNotice(
              message:
                  'Review every date, certainty label, association, and allegation yourself. CaseSaathi does not provide legal advice or submit this draft.',
              type: NoticeType.warning),
        ],
      ],
    );
  }

  Widget _header(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 20),
      child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            const Eyebrow('05 / DOCUMENT PREPARATION'),
            Text('Complaint Builder',
                style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                    fontWeight: FontWeight.w600, letterSpacing: -0.8)),
            const SizedBox(height: 8),
            const Text(
                'Bring reviewed records into an editable draft. Check every detail, remove anything you do not want to share, and approve the document yourself.',
                style: TextStyle(
                    color: ZenomColors.muted, fontSize: 13, height: 1.6)),
            const SizedBox(height: 13),
            Wrap(spacing: 8, runSpacing: 8, children: <Widget>[
              OutlinedButton(
                  onPressed: _resetDraft, child: const Text('Reset draft')),
              ElevatedButton.icon(
                  onPressed: _exporting ? null : _exportDraft,
                  icon: const Icon(Icons.file_download_outlined, size: 16),
                  label: Text(_exporting ? 'Preparing…' : 'Export draft'))
            ]),
          ]),
    );
  }

  Widget _editorPanel(BuildContext context, List<EvidenceRecord> evidence) {
    return ZenomPanel(
      child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            _sectionTitle('01', 'Document details'),
            FieldLabel(
                label: 'Document heading',
                child: TextField(
                    controller: _documentTitle,
                    maxLength: 140,
                    decoration: const InputDecoration(counterText: ''))),
            LayoutBuilder(
                builder: (context, constraints) => constraints.maxWidth < 430
                    ? Column(children: <Widget>[
                        FieldLabel(
                            label: 'Prepared by (optional)',
                            child: TextField(
                                controller: _authorName,
                                decoration: const InputDecoration(
                                    hintText: 'Your name or a neutral label'))),
                        FieldLabel(
                            label: 'Prepared for',
                            child: TextField(
                                controller: _recipient,
                                decoration: const InputDecoration(
                                    hintText:
                                        'Authority / support service / personal record')))
                      ])
                    : Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: <Widget>[
                            Expanded(
                                child: FieldLabel(
                                    label: 'Prepared by (optional)',
                                    child: TextField(
                                        controller: _authorName,
                                        decoration: const InputDecoration(
                                            hintText:
                                                'Your name or a neutral label')))),
                            const SizedBox(width: 10),
                            Expanded(
                                child: FieldLabel(
                                    label: 'Prepared for',
                                    child: TextField(
                                        controller: _recipient,
                                        decoration: const InputDecoration(
                                            hintText:
                                                'Authority / support service / personal record'))))
                          ])),
            const Divider(height: 25),
            _sectionTitle('02', 'Incident summary',
                trailing: const ZenomTag(label: 'Editable')),
            FieldLabel(
                label: 'Record chronology',
                hint:
                    'Generated from current case records; you can edit wording without changing the underlying records.',
                child: TextField(
                    controller: _chronology,
                    minLines: 10,
                    maxLines: 18,
                    style: const TextStyle(
                        fontFamily: 'monospace', fontSize: 11, height: 1.55),
                    decoration: const InputDecoration())),
            FieldLabel(
                label: 'Your statement',
                hint:
                    'Use your own words. Distinguish what you saw, what you were told, and what you are unsure about.',
                child: TextField(
                    controller: _userStatement,
                    minLines: 6,
                    maxLines: 12,
                    textCapitalization: TextCapitalization.sentences,
                    decoration: const InputDecoration(
                        hintText: 'Write your statement here…'))),
            FieldLabel(
                label: 'Date range (optional)',
                child: TextField(
                    controller: _incidentDates,
                    decoration: const InputDecoration(
                        hintText: 'e.g. 7–12 October 2026'))),
            const Divider(height: 25),
            _sectionTitle('03', 'Supporting records',
                trailing:
                    ZenomTag(label: '${_selectedEvidenceIds.length} selected')),
            const Text(
                'Choose the active evidence records you want referenced in this draft. This does not change the underlying records.',
                style: TextStyle(
                    color: ZenomColors.muted, fontSize: 10, height: 1.45)),
            const SizedBox(height: 7),
            if (evidence.isEmpty)
              const Text('No active evidence records added yet.',
                  style: TextStyle(color: ZenomColors.muted, fontSize: 11))
            else
              ...evidence.map((item) => CheckboxListTile(
                  contentPadding: EdgeInsets.zero,
                  dense: true,
                  value: _selectedEvidenceIds.contains(item.evidenceId),
                  onChanged: (value) => setState(() {
                        final next = {..._selectedEvidenceIds};
                        if (value == true) {
                          next.add(item.evidenceId);
                        } else {
                          next.remove(item.evidenceId);
                        }
                        _selectedEvidenceIds = next;
                      }),
                  title: Text(item.originalFilename,
                      style: const TextStyle(
                          fontSize: 11, fontWeight: FontWeight.w600)),
                  subtitle: Text(
                      '${formatBytes(item.sizeBytes)} · ${storageStatusCopy(item.storageStatus).label}',
                      style: const TextStyle(
                          color: ZenomColors.muted, fontSize: 9)),
                  controlAffinity: ListTileControlAffinity.leading)),
          ]),
    );
  }

  Widget _previewPanel(CaseRecord selectedCase, List<String> flags) {
    final composed = _composeDraft(selectedCase);
    return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          ZenomPanel(
            title: 'Review flags',
            child: flags.isEmpty
                ? const Text(
                    'No review flags from the current records. Continue checking every detail yourself.',
                    style: TextStyle(
                        color: ZenomColors.muted, fontSize: 11, height: 1.55),
                  )
                : Column(
                    children: flags
                        .map(
                          (flag) => Container(
                            width: double.infinity,
                            margin: const EdgeInsets.only(bottom: 7),
                            padding: const EdgeInsets.all(9),
                            decoration: BoxDecoration(
                              color: ZenomColors.amberSoft,
                              border:
                                  Border.all(color: const Color(0xFFE8DDC2)),
                              borderRadius: BorderRadius.circular(7),
                            ),
                            child: Row(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: <Widget>[
                                Container(
                                  width: 17,
                                  height: 17,
                                  alignment: Alignment.center,
                                  decoration: const BoxDecoration(
                                    color: Color(0xFFE4C780),
                                    shape: BoxShape.circle,
                                  ),
                                  child: const Text(
                                    '!',
                                    style: TextStyle(
                                      color: Color(0xFF715014),
                                      fontSize: 10,
                                      fontWeight: FontWeight.w800,
                                    ),
                                  ),
                                ),
                                const SizedBox(width: 8),
                                Expanded(
                                  child: Text(
                                    flag,
                                    style: const TextStyle(
                                      color: ZenomColors.muted,
                                      fontSize: 10,
                                      height: 1.4,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        )
                        .toList(),
                  ),
          ),
          const SizedBox(height: 14),
          ZenomPanel(
            eyebrow: 'PREVIEW',
            title: 'User-reviewed draft',
            child: Container(
                width: double.infinity,
                constraints: const BoxConstraints(minHeight: 320),
                padding: const EdgeInsets.all(14),
                color: Colors.white,
                child: SingleChildScrollView(
                    child: Text(composed,
                        style: const TextStyle(
                            color: Color(0xFF5E675D),
                            fontFamily: 'monospace',
                            fontSize: 10,
                            height: 1.6)))),
          ),
        ]);
  }

  Widget _sectionTitle(String number, String title, {Widget? trailing}) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 13),
      child: Row(
        children: <Widget>[
          Container(
            width: 25,
            height: 25,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: const Color(0xFFEDF2EB),
              borderRadius: BorderRadius.circular(6),
            ),
            child: Text(
              number,
              style: const TextStyle(
                color: ZenomColors.accent,
                fontSize: 10,
                fontWeight: FontWeight.w800,
              ),
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              title,
              style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700),
            ),
          ),
          if (trailing != null) trailing,
        ],
      ),
    );
  }

  String _generatedDraft(
      CaseRecord? selectedCase,
      List<IncidentRecord> incidents,
      List<TimelineEventRecord> events,
      List<EvidenceRecord> evidence) {
    if (selectedCase == null) {
      return 'Select or create a case to begin a user-reviewed draft.';
    }
    final lines = <String>[
      'CASE: ${selectedCase.title}',
      '',
      'CONTEXT',
      selectedCase.description.isEmpty
          ? 'Not provided'
          : selectedCase.description,
      '',
      'INCIDENTS'
    ];
    if (incidents.isEmpty) {
      lines.add('- No incident records added yet.');
    } else {
      for (final incident in incidents) {
        lines.add(
            '- ${formatDate(incident.occurredAt)}: ${incident.title}\n  ${incident.description}');
      }
    }
    lines.addAll(<String>['', 'TIMELINE']);
    if (events.isEmpty) {
      lines.add('- No timeline events added yet.');
    } else {
      for (final event in events) {
        lines.add(
            '- ${formatDate(event.happenedAt, fallback: 'Date uncertain')}: ${event.label} [${event.certainty}]');
      }
    }
    lines.addAll(<String>['', 'EVIDENCE INDEX']);
    if (evidence.isEmpty) {
      lines.add('- No active evidence records added yet.');
    } else {
      for (final item in evidence) {
        lines.add(
            '- ${item.originalFilename} — imported ${formatDate(item.importedAt ?? item.createdAt)} — ${storageStatusCopy(item.storageStatus).label}');
      }
    }
    return lines.join('\n');
  }

  void _syncCase(CaseRecord? selectedCase, WorkspaceData workspace) {
    final id = selectedCase?.id;
    if (_loadedCaseId == id) return;
    _loadedCaseId = id;
    final incidents =
        workspace.incidents.where((item) => item.caseId == (id ?? '')).toList();
    final events =
        workspace.timeline.where((item) => item.caseId == (id ?? '')).toList();
    final evidence = workspace.evidence
        .where((item) =>
            item.caseId == (id ?? '') && item.storageStatus != 'deleted')
        .toList();
    _chronology.text =
        _generatedDraft(selectedCase, incidents, events, evidence);
    _statementLoaded = false;
    _userStatement.clear();
    _selectedEvidenceIds = evidence.map((item) => item.evidenceId).toSet();
    if (id == null) return;
    controller.draftStore.load(id).then((saved) {
      if (!mounted || _loadedCaseId != id) return;
      _userStatement.text = saved;
      _statementLoaded = true;
    }, onError: (Object _) {
      // An unreadable stored draft must not be overwritten by new typing.
    });
  }

  void _persistStatement() {
    final id = _loadedCaseId;
    if (!_statementLoaded || id == null) return;
    controller.draftStore.save(id, _userStatement.text);
  }

  List<String> _reviewFlags(
      CaseRecord? selectedCase,
      List<IncidentRecord> incidents,
      List<TimelineEventRecord> events,
      List<EvidenceRecord> evidence) {
    return <String>[
      if (selectedCase == null) 'No case selected',
      if (selectedCase != null && incidents.isEmpty) 'No incident records',
      ...incidents
          .where((item) => item.occurredAt == null)
          .map((item) => 'Incident date not confirmed: ${item.title}'),
      ...events
          .where((item) =>
              item.happenedAt == null || item.certainty == 'uncertain')
          .map((item) => 'Timeline uncertainty: ${item.label}'),
      ...evidence.where((item) => item.incidentId == null).map((item) =>
          'Evidence not associated with an incident: ${item.originalFilename}'),
    ];
  }

  String _composeDraft(CaseRecord selectedCase) {
    final selectedEvidence = controller.workspace.evidence.where((item) =>
        _selectedEvidenceIds.contains(item.evidenceId) &&
        item.storageStatus != 'deleted');
    final supporting = selectedEvidence.isEmpty
        ? '[No supporting records selected.]'
        : selectedEvidence
            .map((item) =>
                '- ${item.originalFilename} — ${storageStatusCopy(item.storageStatus).label}')
            .join('\n');
    return '${_documentTitle.text.trim().isEmpty ? 'Incident record and supporting information' : _documentTitle.text.trim()}\n\nCASE\n${selectedCase.title}\n\nPREPARED BY\n${_authorName.text.trim().isEmpty ? '[Not provided]' : _authorName.text.trim()}\n\nPREPARED FOR\n${_recipient.text.trim().isEmpty ? '[Not provided]' : _recipient.text.trim()}\n\nDATE RANGE\n${_incidentDates.text.trim().isEmpty ? '[Not provided]' : _incidentDates.text.trim()}\n\nRECORD CHRONOLOGY\n${_chronology.text}\n\nUSER STATEMENT\n${_userStatement.text.trim().isEmpty ? '[Add your statement before sharing.]' : _userStatement.text.trim()}\n\nSUPPORTING RECORDS\n$supporting';
  }

  void _resetDraft() {
    final selectedCase = controller.selectedCase;
    _documentTitle.text = 'Incident record and supporting information';
    _authorName.clear();
    _recipient.clear();
    _incidentDates.clear();
    _userStatement.clear();
    _loadedCaseId = null;
    _syncCase(selectedCase, controller.workspace);
    setState(() {});
  }

  Future<void> _exportDraft() async {
    final selectedCase = controller.selectedCase;
    if (selectedCase == null) {
      controller.setNotice('Select or create a case before exporting a draft.',
          NoticeType.warning);
      return;
    }
    setState(() => _exporting = true);
    try {
      final safeName = selectedCase.title
          .replaceAll(RegExp(r'[^a-zA-Z0-9_-]+'), '-')
          .toLowerCase();
      final filename = '${safeName.isEmpty ? 'casesaathi-draft' : safeName}.txt';
      final path = await controller.runExternalInteraction(() =>
          FilePicker.platform.saveFile(
              fileName: filename,
              bytes: Uint8List.fromList(
                  utf8.encode(_composeDraft(selectedCase)))));
      if (mounted && path != null && path.isNotEmpty) {
        controller.setNotice(
            'Draft exported to $path. Review it before sharing.',
            NoticeType.success);
      }
    } catch (error) {
      if (mounted) {
        controller.setNotice('Draft export failed: $error', NoticeType.error);
      }
    } finally {
      if (mounted) setState(() => _exporting = false);
    }
  }
}
