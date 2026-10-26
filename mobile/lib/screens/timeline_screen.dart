import 'package:flutter/material.dart';

import '../models.dart';
import '../session_controller.dart';
import '../theme.dart';
import '../widgets.dart';
import 'app_shell.dart';

class TimelineScreen extends StatefulWidget {
  const TimelineScreen({super.key, required this.controller});

  final ZenomController controller;

  @override
  State<TimelineScreen> createState() => _TimelineScreenState();
}

class _TimelineScreenState extends State<TimelineScreen> {
  final _searchController = TextEditingController();
  final _incidentTitle = TextEditingController();
  final _incidentDescription = TextEditingController();
  final _eventLabel = TextEditingController();
  String _certainty = 'user_reported';
  String _eventIncidentId = '';
  DateTime? _incidentDate;
  DateTime? _eventDate;
  DateTime? _fromDate;
  DateTime? _toDate;
  final _incidentFormKey = GlobalKey();

  ZenomController get controller => widget.controller;

  @override
  void dispose() {
    _searchController.dispose();
    _incidentTitle.dispose();
    _incidentDescription.dispose();
    _eventLabel.dispose();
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
    final records =
        _records(incidents, events, evidence).where(_matches).toList();
    return RefreshIndicator(
      onRefresh: controller.refreshAll,
      color: ZenomColors.accent,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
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
                title: 'Create or select a case',
                child: EmptyState(
                    title:
                        'Timeline entries need an authenticated case record.',
                    message:
                        'Create a case on Dashboard before adding an incident or note.',
                    action: OutlinedButton(
                        onPressed: () => AppShellScope.of(context)
                            .navigate(AppSection.dashboard),
                        child: const Text('Go to Dashboard'))))
          else ...<Widget>[
            _filterBar(context),
            ZenomPanel(
              title: 'Recorded events',
              trailing: ZenomTag(
                  label: '${records.length} records',
                  color: ZenomColors.inkSecondary,
                  background: ZenomColors.surfaceSoft),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  Text('${records.length} entries · source-labelled',
                      style: const TextStyle(
                          color: ZenomColors.muted, fontSize: 11)),
                  const SizedBox(height: 12),
                  if (records.isEmpty)
                    EmptyState(
                        title: 'No matching entries',
                        message:
                            'Try a different search term or clear the current filters.',
                        action: OutlinedButton(
                            onPressed: _clearFilters,
                            child: const Text('Clear filters')))
                  else
                    ...records.map((record) => _TimelineRecord(record: record)),
                ],
              ),
            ),
            const SizedBox(height: 14),
            LayoutBuilder(
              builder: (context, constraints) {
                final incidentPanel = _incidentPanel(context);
                final eventPanel = _eventPanel(context, incidents);
                return constraints.maxWidth < 680
                    ? Column(children: <Widget>[
                        incidentPanel,
                        const SizedBox(height: 14),
                        eventPanel
                      ])
                    : Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: <Widget>[
                            Expanded(child: incidentPanel),
                            const SizedBox(width: 14),
                            Expanded(child: eventPanel)
                          ]);
              },
            ),
            const SizedBox(height: 14),
            ZenomPanel(
              title: 'Reading the record',
              child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: const <Widget>[
                    _LegendRow(
                        label: 'User reported',
                        detail: "Added from a person's account of events.",
                        tone: StatusTone.ready),
                    _LegendRow(
                        label: 'Imported',
                        detail:
                            'A file was added; its claims may not be validated.',
                        tone: StatusTone.muted),
                    _LegendRow(
                        label: 'Uncertain',
                        detail:
                            'A date, association, or recollection needs review.',
                        tone: StatusTone.pending),
                  ]),
            ),
          ],
        ],
      ),
    );
  }

  Widget _header(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 20),
      child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            const Eyebrow('03 / CHRONOLOGY'),
            Text('02 — Incident Timeline',
                style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                    fontWeight: FontWeight.w600, letterSpacing: -0.8)),
            const SizedBox(height: 8),
            const Text(
                'A chronology of what has been recorded—not a conclusion about who is responsible. Source times and user recollections are kept distinct.',
                style: TextStyle(
                    color: ZenomColors.muted, fontSize: 13, height: 1.6)),
            const SizedBox(height: 13),
            OutlinedButton.icon(
                onPressed: () {
                  final target = _incidentFormKey.currentContext;
                  if (target != null) {
                    Scrollable.ensureVisible(target,
                        duration: const Duration(milliseconds: 250));
                  }
                },
                icon: const Icon(Icons.add, size: 16),
                label: const Text('Add note')),
          ]),
    );
  }

  Widget _filterBar(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: Column(children: <Widget>[
        TextField(
            controller: _searchController,
            onChanged: (_) => setState(() {}),
            decoration: const InputDecoration(
                prefixIcon: Icon(Icons.search, size: 18),
                hintText: 'Search events or evidence…',
                isDense: true)),
        const SizedBox(height: 8),
        Row(children: <Widget>[
          Expanded(
              child: _dateFilterButton(context, 'From date', _fromDate,
                  (date) => setState(() => _fromDate = date))),
          const SizedBox(width: 7),
          Expanded(
              child: _dateFilterButton(context, 'To date', _toDate,
                  (date) => setState(() => _toDate = date))),
          const SizedBox(width: 7),
          IconButton(
              onPressed: _clearFilters,
              tooltip: 'Clear filters',
              icon: const Icon(Icons.filter_alt_off_outlined, size: 19)),
        ]),
      ]),
    );
  }

  Widget _dateFilterButton(BuildContext context, String label, DateTime? value,
      ValueChanged<DateTime?> onChanged) {
    return OutlinedButton.icon(
      onPressed: () async {
        final date = await showDatePicker(
            context: context,
            firstDate: DateTime(2000),
            lastDate: DateTime(2100),
            initialDate: value ?? DateTime.now());
        if (date != null) onChanged(date);
      },
      icon: const Icon(Icons.calendar_today_outlined, size: 14),
      label: Text(
          value == null ? label : '${value.day}/${value.month}/${value.year}',
          overflow: TextOverflow.ellipsis),
    );
  }

  Widget _incidentPanel(BuildContext context) {
    return ZenomPanel(
      key: _incidentFormKey,
      eyebrow: 'ADD AN INCIDENT',
      title: 'Record what happened',
      child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            const Text(
                'Incident title and description are required. A date is optional and stays user-reported when supplied.',
                style: TextStyle(
                    color: ZenomColors.muted, fontSize: 10, height: 1.45)),
            const SizedBox(height: 12),
            FieldLabel(
                label: 'Incident title',
                child: TextField(
                    controller: _incidentTitle,
                    textCapitalization: TextCapitalization.sentences,
                    decoration: const InputDecoration(
                        hintText: 'A neutral description of the incident'))),
            FieldLabel(
                label: 'Description',
                child: TextField(
                    controller: _incidentDescription,
                    minLines: 3,
                    maxLines: 5,
                    textCapitalization: TextCapitalization.sentences,
                    decoration: const InputDecoration(
                        hintText: 'Your words, not an automated conclusion.'))),
            _datePickerRow(context, 'Occurred on (optional)', _incidentDate,
                (date) => setState(() => _incidentDate = date)),
            SizedBox(
                width: double.infinity,
                child: ElevatedButton.icon(
                    onPressed: controller.busy ? null : _saveIncident,
                    icon: const Icon(Icons.save_outlined, size: 16),
                    label:
                        Text(controller.busy ? 'Saving…' : 'Save incident'))),
          ]),
    );
  }

  Widget _eventPanel(BuildContext context, List<IncidentRecord> incidents) {
    final activeIncidentId =
        incidents.any((item) => item.id == _eventIncidentId)
            ? _eventIncidentId
            : '';
    return ZenomPanel(
      eyebrow: 'ADD A TIMELINE NOTE',
      title: 'Keep chronology source-labelled',
      child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            FieldLabel(
                label: 'Event label',
                child: TextField(
                    controller: _eventLabel,
                    textCapitalization: TextCapitalization.sentences,
                    decoration: const InputDecoration(
                        hintText: 'e.g. Message received'))),
            _datePickerRow(context, 'Happened on (optional)', _eventDate,
                (date) => setState(() => _eventDate = date)),
            FieldLabel(
                label: 'Certainty',
                child: DropdownButtonFormField<String>(
                    initialValue: _certainty,
                    items: const <DropdownMenuItem<String>>[
                      DropdownMenuItem(
                          value: 'user_reported', child: Text('User reported')),
                      DropdownMenuItem(
                          value: 'metadata', child: Text('Imported metadata')),
                      DropdownMenuItem(
                          value: 'uncertain', child: Text('Uncertain'))
                    ],
                    onChanged: (value) =>
                        setState(() => _certainty = value ?? 'user_reported'))),
            FieldLabel(
                label: 'Associated incident (optional)',
                child: DropdownButtonFormField<String>(
                    initialValue:
                        activeIncidentId.isEmpty ? null : activeIncidentId,
                    hint: const Text('Unassociated note'),
                    isExpanded: true,
                    items: <DropdownMenuItem<String>>[
                      const DropdownMenuItem(
                          value: '', child: Text('Unassociated note')),
                      ...incidents.map((item) => DropdownMenuItem(
                          value: item.id,
                          child: Text(item.title,
                              overflow: TextOverflow.ellipsis)))
                    ],
                    onChanged: (value) =>
                        setState(() => _eventIncidentId = value ?? ''))),
            SizedBox(
                width: double.infinity,
                child: ElevatedButton.icon(
                    onPressed: controller.busy ? null : _saveEvent,
                    icon: const Icon(Icons.add, size: 16),
                    label: Text(
                        controller.busy ? 'Saving…' : 'Save timeline event'))),
          ]),
    );
  }

  Widget _datePickerRow(BuildContext context, String label, DateTime? value,
      ValueChanged<DateTime?> onChanged) {
    return FieldLabel(
        label: label,
        child: OutlinedButton.icon(
            onPressed: () => _pickDateTime(context, value, onChanged),
            icon: const Icon(Icons.calendar_today_outlined, size: 15),
            label: Align(
                alignment: Alignment.centerLeft,
                child: Text(value == null
                    ? 'Date not confirmed'
                    : formatDate(value, fallback: 'Date not confirmed')))));
  }

  Future<void> _pickDateTime(BuildContext context, DateTime? value,
      ValueChanged<DateTime?> onChanged) async {
    final now = DateTime.now();
    final date = await showDatePicker(
        context: context,
        firstDate: DateTime(2000),
        lastDate: DateTime(2100),
        initialDate: value ?? now);
    if (date == null || !context.mounted) return;
    final initialTime = value == null
        ? TimeOfDay.fromDateTime(now)
        : TimeOfDay.fromDateTime(value);
    final time =
        await showTimePicker(context: context, initialTime: initialTime);
    if (time == null) return;
    onChanged(
        DateTime(date.year, date.month, date.day, time.hour, time.minute));
  }

  Future<void> _saveIncident() async {
    if (_incidentTitle.text.trim().isEmpty ||
        _incidentDescription.text.trim().isEmpty) {
      controller.setNotice(
          'Incident title and description are required.', NoticeType.warning);
      return;
    }
    final saved = await controller.createIncident(
        title: _incidentTitle.text,
        description: _incidentDescription.text,
        occurredAt: _incidentDate);
    if (!saved || !mounted) return;
    _incidentTitle.clear();
    _incidentDescription.clear();
    setState(() => _incidentDate = null);
  }

  Future<void> _saveEvent() async {
    if (_eventLabel.text.trim().isEmpty) {
      controller.setNotice('Timeline label is required.', NoticeType.warning);
      return;
    }
    final incidents = controller.workspace.incidents
        .where((item) => item.caseId == controller.effectiveCaseId)
        .toList();
    final incidentId = incidents.any((item) => item.id == _eventIncidentId)
        ? _eventIncidentId
        : '';
    final saved = await controller.createTimelineEvent(
        incidentId: incidentId.isEmpty ? null : incidentId,
        label: _eventLabel.text,
        happenedAt: _eventDate,
        certainty: _certainty);
    if (!saved || !mounted) return;
    _eventLabel.clear();
    setState(() {
      _eventDate = null;
      _eventIncidentId = '';
    });
  }

  List<_TimelineItem> _records(List<IncidentRecord> incidents,
      List<TimelineEventRecord> events, List<EvidenceRecord> evidence) {
    final records = <_TimelineItem>[
      ...incidents.map((item) => _TimelineItem(
          kind: 'incident',
          id: item.id,
          label: item.title,
          detail: item.description,
          at: item.occurredAt ?? item.createdAt,
          certainty: item.occurrenceCertainty,
          associated: true)),
      ...events.map((item) => _TimelineItem(
          kind: 'timeline',
          id: item.id,
          label: item.label,
          detail:
              'Provenance: ${stringValue(item.provenance['enteredBy'], 'recorded by user')}',
          at: item.happenedAt ?? item.createdAt,
          certainty: item.certainty,
          associated: item.incidentId != null)),
      ...evidence.map((item) => _TimelineItem(
          kind: 'evidence',
          id: item.evidenceId,
          label: 'Evidence imported: ${item.originalFilename}',
          detail: item.incidentId == null
              ? 'Unassociated original. Import time is recorded separately from any event date.'
              : 'Original associated with an incident.',
          at: item.eventTime ?? item.importedAt ?? item.createdAt,
          certainty: 'metadata',
          associated: item.incidentId != null)),
    ];
    records
        .sort((a, b) => (a.at ?? DateTime(0)).compareTo(b.at ?? DateTime(0)));
    return records;
  }

  bool _matches(_TimelineItem item) {
    final query = _searchController.text.trim().toLowerCase();
    final textMatch = query.isEmpty ||
        '${item.label} ${item.detail} ${item.certainty}'
            .toLowerCase()
            .contains(query);
    final day = item.at == null
        ? null
        : DateTime(item.at!.year, item.at!.month, item.at!.day);
    final fromMatch = _fromDate == null ||
        (day != null &&
            !day.isBefore(
                DateTime(_fromDate!.year, _fromDate!.month, _fromDate!.day)));
    final toMatch = _toDate == null ||
        (day != null &&
            !day.isAfter(
                DateTime(_toDate!.year, _toDate!.month, _toDate!.day)));
    return textMatch && fromMatch && toMatch;
  }

  void _clearFilters() {
    _searchController.clear();
    setState(() {
      _fromDate = null;
      _toDate = null;
    });
  }
}

class _TimelineItem {
  const _TimelineItem(
      {required this.kind,
      required this.id,
      required this.label,
      required this.detail,
      required this.at,
      required this.certainty,
      required this.associated});

  final String kind;
  final String id;
  final String label;
  final String detail;
  final DateTime? at;
  final String certainty;
  final bool associated;
}

class _TimelineRecord extends StatelessWidget {
  const _TimelineRecord({required this.record});

  final _TimelineItem record;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 15),
      child:
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: <Widget>[
        Column(children: <Widget>[
          Container(
              width: 11,
              height: 11,
              margin: const EdgeInsets.only(top: 4),
              decoration: BoxDecoration(
                  color: Colors.white,
                  shape: BoxShape.circle,
                  border:
                      Border.all(color: const Color(0xFF789B80), width: 2))),
          Container(width: 1, height: 67, color: const Color(0xFFDCE3D9))
        ]),
        const SizedBox(width: 12),
        Expanded(
            child: Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      Text(formatDate(record.at, fallback: 'Date uncertain'),
                          style: const TextStyle(
                              color: Color(0xFF7E867B),
                              fontSize: 10,
                              fontWeight: FontWeight.w800,
                              letterSpacing: .5)),
                      const SizedBox(height: 5),
                      Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: <Widget>[
                            Expanded(
                                child: Text(record.label,
                                    style: const TextStyle(
                                        fontSize: 13,
                                        fontWeight: FontWeight.w700))),
                            const SizedBox(width: 8),
                            Text('${record.kind} · ${record.certainty}',
                                style: const TextStyle(
                                    color: ZenomColors.muted, fontSize: 9))
                          ]),
                      const SizedBox(height: 6),
                      Text(record.detail,
                          style: const TextStyle(
                              color: Color(0xFF667064),
                              fontSize: 11,
                              height: 1.55)),
                      const SizedBox(height: 7),
                      Wrap(spacing: 6, children: <Widget>[
                        ZenomTag(
                            label: record.kind,
                            color: ZenomColors.inkSecondary,
                            background: const Color(0xFFFCFCFA)),
                        ZenomTag(
                            label: record.associated
                                ? 'Associated record'
                                : 'Unconfirmed association',
                            color: record.associated
                                ? ZenomColors.green
                                : ZenomColors.amber,
                            background: record.associated
                                ? const Color(0xFFEDF4ED)
                                : ZenomColors.amberSoft)
                      ]),
                    ]))),
      ]),
    );
  }
}

class _LegendRow extends StatelessWidget {
  const _LegendRow(
      {required this.label, required this.detail, required this.tone});

  final String label;
  final String detail;
  final StatusTone tone;

  @override
  Widget build(BuildContext context) {
    final color = tone == StatusTone.ready
        ? ZenomColors.green
        : tone == StatusTone.pending
            ? ZenomColors.amber
            : ZenomColors.muted;
    final background = tone == StatusTone.ready
        ? const Color(0xFFEDF4ED)
        : tone == StatusTone.pending
            ? ZenomColors.amberSoft
            : ZenomColors.surfaceSoft;
    return Padding(
        padding: const EdgeInsets.only(bottom: 11),
        child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              ZenomTag(label: label, color: color, background: background),
              const SizedBox(width: 9),
              Expanded(
                  child: Text(detail,
                      style: const TextStyle(
                          color: ZenomColors.inkSecondary,
                          fontSize: 11,
                          height: 1.45)))
            ]));
  }
}
