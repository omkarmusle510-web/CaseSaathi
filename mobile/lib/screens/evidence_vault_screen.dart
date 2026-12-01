import 'dart:io';
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';

import '../models.dart';
import '../session_controller.dart';
import '../theme.dart';
import '../widgets.dart';
import 'app_shell.dart';

class EvidenceVaultScreen extends StatefulWidget {
  const EvidenceVaultScreen({super.key, required this.controller});

  final ZenomController controller;

  @override
  State<EvidenceVaultScreen> createState() => _EvidenceVaultScreenState();
}

class _EvidenceVaultScreenState extends State<EvidenceVaultScreen> {
  String _caseFilter = 'all';
  String _incidentId = '';
  PlatformFile? _pickedFile;
  Uint8List? _pickedBytes;
  bool _externalConsent = false;
  bool _picking = false;
  final _incidentTitle = TextEditingController();
  final _incidentDescription = TextEditingController();
  final _eventLabel = TextEditingController();
  String _certainty = 'user_reported';
  String _eventIncidentId = '';
  DateTime? _incidentDate;
  DateTime? _eventDate;
  final _uploadFormKey = GlobalKey();

  ZenomController get controller => widget.controller;

  @override
  void dispose() {
    _incidentTitle.dispose();
    _incidentDescription.dispose();
    _eventLabel.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final workspace = controller.workspace;
    final selectedCase = controller.selectedCase;
    final activeFilter = _caseFilter == 'all' ||
            workspace.cases.any((item) => item.id == _caseFilter)
        ? _caseFilter
        : 'all';
    final evidence = workspace.evidence
        .where((item) => activeFilter == 'all' || item.caseId == activeFilter)
        .toList();
    final uploadCaseId =
        activeFilter == 'all' ? controller.effectiveCaseId : activeFilter;
    final caseIncidents = workspace.incidents
        .where((item) => item.caseId == uploadCaseId)
        .toList();
    final activeIncidentId =
        caseIncidents.any((item) => item.id == _incidentId) ? _incidentId : '';
    final externalReady =
        controller.storageStatus?.externalRouting.enabledByPolicy == true &&
            controller.storageStatus?.externalRouting.status == 'ready';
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
          Row(
            children: <Widget>[
              const Eyebrow('CURRENT CASE'),
              const SizedBox(width: 9),
              Expanded(
                child: DropdownButtonFormField<String>(
                  initialValue: activeFilter,
                  isExpanded: true,
                  decoration: const InputDecoration(isDense: true),
                  items: <DropdownMenuItem<String>>[
                    const DropdownMenuItem(
                        value: 'all', child: Text('All cases')),
                    ...workspace.cases.map((item) => DropdownMenuItem(
                        value: item.id,
                        child:
                            Text(item.title, overflow: TextOverflow.ellipsis))),
                  ],
                  onChanged: (value) {
                    final next = value ?? 'all';
                    setState(() {
                      _caseFilter = next;
                      _incidentId = '';
                    });
                    if (next != 'all') controller.selectCase(next);
                  },
                ),
              ),
              const SizedBox(width: 9),
              Text('${evidence.length} records',
                  style:
                      const TextStyle(color: ZenomColors.muted, fontSize: 11)),
            ],
          ),
          const SizedBox(height: 12),
          ZenomPanel(
            title: 'Case evidence',
            trailing: ZenomTag(
                label: '${evidence.length} records',
                color: ZenomColors.inkSecondary,
                background: ZenomColors.surfaceSoft),
            child: evidence.isEmpty
                ? const EmptyState(
                    title: 'No evidence in this view',
                    message:
                        'Add an original file to begin building your record.')
                : Column(
                    children: evidence
                        .map((item) => _EvidenceCard(
                            evidence: item, controller: controller))
                        .toList()),
          ),
          const SizedBox(height: 14),
          ZenomPanel(
            key: _uploadFormKey,
            eyebrow: 'ADD AN ORIGINAL',
            title: 'Keep a source file with this case',
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                const Text(
                    'Select a file from your device, then connect it to the event it may help document. A selected file is not proof of secure storage; the backend must verify the provider object and canonical metadata.',
                    style: TextStyle(
                        color: ZenomColors.muted, fontSize: 11, height: 1.55)),
                const SizedBox(height: 13),
                OutlinedButton.icon(
                  onPressed: _picking || controller.busy ? null : _pickFile,
                  icon: _picking
                      ? const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2))
                      : const Icon(Icons.attach_file, size: 17),
                  label: Text(_picking ? 'Selecting…' : 'Choose evidence file'),
                ),
                if (_pickedFile != null) ...<Widget>[
                  const SizedBox(height: 10),
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.all(11),
                    decoration: BoxDecoration(
                        color: ZenomColors.surfaceSoft,
                        borderRadius: BorderRadius.circular(8)),
                    child: Row(children: <Widget>[
                      const Icon(Icons.insert_drive_file_outlined,
                          color: ZenomColors.accent, size: 19),
                      const SizedBox(width: 9),
                      Expanded(
                          child: Text(
                              '${_pickedFile!.name}\n${formatBytes(_pickedBytes?.length ?? _pickedFile!.size)}',
                              style:
                                  const TextStyle(fontSize: 11, height: 1.45),
                              overflow: TextOverflow.ellipsis)),
                      IconButton(
                          onPressed: () => setState(() {
                                _pickedFile = null;
                                _pickedBytes = null;
                              }),
                          icon: const Icon(Icons.close, size: 17),
                          tooltip: 'Remove selected file')
                    ]),
                  ),
                ],
                const SizedBox(height: 13),
                DropdownButtonFormField<String>(
                  initialValue:
                      activeIncidentId.isEmpty ? null : activeIncidentId,
                  isExpanded: true,
                  decoration: const InputDecoration(
                      labelText: 'Associate with incident (optional)'),
                  hint: const Text('Unassociated original'),
                  items: <DropdownMenuItem<String>>[
                    const DropdownMenuItem(
                        value: '', child: Text('Unassociated original')),
                    ...caseIncidents.map((item) => DropdownMenuItem(
                        value: item.id,
                        child:
                            Text(item.title, overflow: TextOverflow.ellipsis))),
                  ],
                  onChanged: (value) =>
                      setState(() => _incidentId = value ?? ''),
                ),
                const SizedBox(height: 10),
                if (!externalReady && _externalConsent)
                  const ZenomNotice(
                      message:
                          'External evidence routing is not enabled by the current server policy. Clear consent or wait for the backend policy to report a ready external provider.',
                      type: NoticeType.warning),
                CheckboxListTile(
                  contentPadding: EdgeInsets.zero,
                  value: _externalConsent,
                  onChanged: externalReady
                      ? (value) =>
                          setState(() => _externalConsent = value ?? false)
                      : null,
                  title: const Text('I consent to approved external processing',
                      style:
                          TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
                  subtitle: Text(
                      externalReady
                          ? 'The current authenticated policy reports an approved external Drive route.'
                          : 'External routing is unavailable under the current server policy.',
                      style: const TextStyle(
                          color: ZenomColors.muted, fontSize: 10, height: 1.4)),
                  controlAffinity: ListTileControlAffinity.leading,
                ),
                const SizedBox(height: 5),
                SizedBox(
                    width: double.infinity,
                    child: ElevatedButton.icon(
                        onPressed: _pickedBytes == null ||
                                uploadCaseId.isEmpty ||
                                controller.busy
                            ? null
                            : () => _upload(activeIncidentId),
                        icon: const Icon(Icons.cloud_upload_outlined, size: 17),
                        label: Text(controller.busy
                            ? 'Uploading…'
                            : 'Upload and verify original'))),
              ],
            ),
          ),
          const SizedBox(height: 14),
          LayoutBuilder(
            builder: (context, constraints) {
              final incidentPanel = _incidentPanel(context, uploadCaseId);
              final eventPanel = _eventPanel(context, caseIncidents);
              return constraints.maxWidth < 680
                  ? Column(children: <Widget>[
                      incidentPanel,
                      const SizedBox(height: 14),
                      eventPanel,
                    ])
                  : Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                        Expanded(child: incidentPanel),
                        const SizedBox(width: 14),
                        Expanded(child: eventPanel),
                      ],
                    );
            },
          ),
          const SizedBox(height: 14),
          LayoutBuilder(
            builder: (context, constraints) {
              final checklist = ZenomPanel(
                  title: 'Evidence checklist',
                  child: Column(children: const <Widget>[
                    _ChecklistItem(
                        title: 'Original filename retained',
                        detail: 'Displayed for imported records.'),
                    _ChecklistItem(
                        title: 'Incident link can be added',
                        detail: 'Associations need your review.'),
                    _ChecklistItem(
                        title: 'Integrity verification',
                        detail:
                            'Storage status is reported by the authenticated backend.'),
                  ]));
              final storage = ZenomPanel(
                  title: 'Storage status',
                  child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                        const Text(
                            'Provider verification is separate from the evidence index.',
                            style: TextStyle(
                                color: ZenomColors.muted, fontSize: 11)),
                        const SizedBox(height: 11),
                        const ZenomNotice(
                            message:
                                'Do not treat a selected file or filename as proof of secure storage. CaseSaathi only shows a verified state after the backend confirms the provider object and canonical metadata.',
                            type: NoticeType.warning),
                        OutlinedButton.icon(
                            onPressed: () => AppShellScope.of(context)
                                .navigate(AppSection.storageAdmin),
                            icon: const Icon(Icons.shield_outlined, size: 16),
                            label: const Text('View storage administration')),
                      ]));
              return constraints.maxWidth < 680
                  ? Column(children: <Widget>[
                      checklist,
                      const SizedBox(height: 14),
                      storage
                    ])
                  : Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                          Expanded(child: checklist),
                          const SizedBox(width: 14),
                          Expanded(child: storage)
                        ]);
            },
          ),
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
            const Eyebrow('02 / EVIDENCE'),
            Text('Evidence Vault',
                style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                    fontWeight: FontWeight.w600, letterSpacing: -0.8)),
            const SizedBox(height: 8),
            const Text(
                'A private, structured place for original records. Keep the source file, then connect it to the event it may help document.',
                style: TextStyle(
                    color: ZenomColors.muted, fontSize: 13, height: 1.6)),
            const SizedBox(height: 14),
            Wrap(spacing: 8, runSpacing: 8, children: <Widget>[
              OutlinedButton.icon(
                  onPressed: () =>
                      AppShellScope.of(context).navigate(AppSection.dashboard),
                  icon: const Icon(Icons.add, size: 16),
                  label: const Text('New case')),
              ElevatedButton.icon(
                  onPressed: () {
                    final target = _uploadFormKey.currentContext;
                    if (target != null) {
                      Scrollable.ensureVisible(target,
                          duration: const Duration(milliseconds: 250));
                    }
                  },
                  icon: const Icon(Icons.upload_outlined, size: 16),
                  label: const Text('Add evidence'))
            ]),
          ]),
    );
  }

  Future<void> _pickFile() async {
    setState(() => _picking = true);
    try {
      final result = await controller.runExternalInteraction(() => FilePicker
          .platform
          .pickFiles(type: FileType.any, allowMultiple: false, withData: true));
      if (result == null || result.files.isEmpty) return;
      final file = result.files.single;
      Uint8List? bytes = file.bytes;
      if (bytes == null && file.path != null) {
        bytes = await File(file.path!).readAsBytes();
      }
      if (bytes == null || bytes.isEmpty) {
        if (mounted) {
          widget.controller.setNotice(
              'The selected file could not be read on this device.',
              NoticeType.error);
        }
        return;
      }
      if (bytes.length > 25 * 1024 * 1024) {
        if (mounted) {
          widget.controller
              .setNotice('Files must be 25 MB or smaller.', NoticeType.warning);
        }
        return;
      }
      if (mounted) {
        setState(() {
          _pickedFile = file;
          _pickedBytes = bytes;
        });
      }
    } catch (error) {
      if (mounted) {
        widget.controller
            .setNotice('Evidence selection failed: $error', NoticeType.error);
      }
    } finally {
      if (mounted) setState(() => _picking = false);
    }
  }

  Future<void> _upload(String incidentId) async {
    final bytes = _pickedBytes;
    final file = _pickedFile;
    if (bytes == null || file == null) return;
    final uploaded = await controller.uploadEvidence(
        filename: file.name,
        bytes: bytes,
        incidentId: incidentId.isEmpty ? null : incidentId,
        externalProcessingConsent: _externalConsent);
    if (uploaded && mounted) {
      setState(() {
        _pickedFile = null;
        _pickedBytes = null;
        _incidentId = '';
        _externalConsent = false;
      });
    }
  }

  Widget _incidentPanel(BuildContext context, String caseId) {
    return ZenomPanel(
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
                  onPressed:
                      caseId.isEmpty || controller.busy ? null : _saveIncident,
                  icon: const Icon(Icons.save_outlined, size: 16),
                  label: Text(controller.busy ? 'Saving…' : 'Save incident'))),
        ],
      ),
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
                        child:
                            Text(item.title, overflow: TextOverflow.ellipsis)))
                  ],
                  onChanged: (value) =>
                      setState(() => _eventIncidentId = value ?? ''))),
          SizedBox(
              width: double.infinity,
              child: ElevatedButton.icon(
                  onPressed:
                      controller.busy || controller.effectiveCaseId.isEmpty
                          ? null
                          : _saveEvent,
                  icon: const Icon(Icons.add, size: 16),
                  label: Text(
                      controller.busy ? 'Saving…' : 'Save timeline event'))),
        ],
      ),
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
}

class _EvidenceCard extends StatelessWidget {
  const _EvidenceCard({required this.evidence, required this.controller});

  final EvidenceRecord evidence;
  final ZenomController controller;

  @override
  Widget build(BuildContext context) {
    final canRetrieve =
        <String>{'uploaded', 'already_exists'}.contains(evidence.storageStatus);
    final canReconcile = <String>{
      'reconciliation_required',
      'upload_failed',
      'deletion_failed'
    }.contains(evidence.storageStatus);
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
          color: const Color(0xFFFCFCFA),
          border: Border.all(color: ZenomColors.line),
          borderRadius: BorderRadius.circular(9)),
      child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  _FileExtensionBadge(filename: evidence.originalFilename),
                  const SizedBox(width: 9),
                  Expanded(
                      child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: <Widget>[
                        Text(evidence.originalFilename,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                                fontSize: 12, fontWeight: FontWeight.w700)),
                        const SizedBox(height: 3),
                        Text(
                            '${formatBytes(evidence.sizeBytes)} · ${evidence.sha256.isEmpty ? 'Integrity pending' : 'SHA-256 recorded'}',
                            style: const TextStyle(
                                color: ZenomColors.muted, fontSize: 10))
                      ])),
                  StatusBadge(evidence.storageStatus, compact: true)
                ]),
            const SizedBox(height: 11),
            Wrap(spacing: 14, runSpacing: 8, children: <Widget>[
              _meta('Imported',
                  formatDate(evidence.importedAt ?? evidence.createdAt)),
              _meta('Destination',
                  destinationLabel(evidence.storageObject?.storageProviderId)),
              _meta(
                  'Review',
                  evidence.reviewStatus.isEmpty
                      ? 'User review required'
                      : evidence.reviewStatus),
            ]),
            const SizedBox(height: 8),
            Text(
                'Evidence ID: ${evidence.evidenceId}${evidence.incidentId == null ? ' · Unassociated evidence' : ' · Associated with an incident'}',
                style: const TextStyle(
                    color: ZenomColors.mutedLight, fontSize: 9)),
            const SizedBox(height: 9),
            Wrap(spacing: 6, runSpacing: 5, children: <Widget>[
              if (canRetrieve)
                TextButton.icon(
                    onPressed:
                        controller.busy ? null : () => _retrieve(context),
                    icon: const Icon(Icons.download_outlined, size: 15),
                    label: const Text('Retrieve verified original')),
              if (canReconcile)
                TextButton.icon(
                    onPressed: controller.busy
                        ? null
                        : () => controller.reconcileEvidence(evidence),
                    icon: const Icon(Icons.sync, size: 15),
                    label: const Text('Reconcile status')),
              if (evidence.storageStatus != 'deleted')
                TextButton.icon(
                    onPressed: controller.busy ? null : () => _delete(context),
                    style:
                        TextButton.styleFrom(foregroundColor: ZenomColors.red),
                    icon: const Icon(Icons.delete_outline, size: 15),
                    label: const Text('Delete original')),
            ]),
          ]),
    );
  }

  Widget _meta(String label, String value) => SizedBox(
      width: 140,
      child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            Text(label,
                style: const TextStyle(color: ZenomColors.muted, fontSize: 9)),
            const SizedBox(height: 2),
            Text(value,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style:
                    const TextStyle(fontSize: 10, fontWeight: FontWeight.w600))
          ]));

  Future<void> _retrieve(BuildContext context) async {
    final result = await controller.downloadEvidence(evidence);
    if (result == null || !context.mounted) return;
    try {
      final path = await controller.runExternalInteraction(() =>
          FilePicker.platform.saveFile(
              fileName: result.filename,
              bytes: Uint8List.fromList(result.bytes)));
      if (path != null && path.isNotEmpty) {
        controller.setNotice(
            'The verified original was saved to $path.', NoticeType.success);
      }
    } catch (error) {
      controller.setNotice(
          'The original was verified but could not be saved: $error',
          NoticeType.error);
    }
  }

  Future<void> _delete(BuildContext context) async {
    final confirmed = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
                title: const Text('Delete original?'),
                content: Text(
                    'Delete “${evidence.originalFilename}” from its verified provider?'),
                actions: <Widget>[
                  TextButton(
                      onPressed: () => Navigator.pop(context, false),
                      child: const Text('Cancel')),
                  ElevatedButton(
                      onPressed: () => Navigator.pop(context, true),
                      style: ElevatedButton.styleFrom(
                          backgroundColor: ZenomColors.red),
                      child: const Text('Delete'))
                ]));
    if (confirmed == true) await controller.deleteEvidence(evidence);
  }
}

class _ChecklistItem extends StatelessWidget {
  const _ChecklistItem({required this.title, required this.detail});

  final String title;
  final String detail;

  @override
  Widget build(BuildContext context) {
    return Padding(
        padding: const EdgeInsets.only(bottom: 14),
        child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Container(
                  width: 9,
                  height: 9,
                  margin: const EdgeInsets.only(top: 4),
                  decoration: BoxDecoration(
                      color: Colors.white,
                      shape: BoxShape.circle,
                      border: Border.all(
                          color: const Color(0xFF8AAB91), width: 2))),
              const SizedBox(width: 10),
              Expanded(
                  child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                    Text(title,
                        style: const TextStyle(
                            fontSize: 12, fontWeight: FontWeight.w600)),
                    const SizedBox(height: 3),
                    Text(detail,
                        style: const TextStyle(
                            color: ZenomColors.muted, fontSize: 10))
                  ]))
            ]));
  }
}

class _FileExtensionBadge extends StatelessWidget {
  const _FileExtensionBadge({required this.filename});

  final String filename;

  @override
  Widget build(BuildContext context) {
    final parts = filename.split('.');
    final extension = parts.length > 1 ? parts.last : 'FILE';
    final label = extension
        .substring(0, extension.length > 4 ? 4 : extension.length)
        .toUpperCase();
    return Container(
      width: 34,
      height: 38,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: const Color(0xFFF8FAF6),
        border: Border.all(color: ZenomColors.line),
        borderRadius: BorderRadius.circular(5),
      ),
      child: Text(label,
          style: const TextStyle(
              color: ZenomColors.accent,
              fontSize: 8,
              fontWeight: FontWeight.w800)),
    );
  }
}
