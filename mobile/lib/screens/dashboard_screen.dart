import 'package:flutter/material.dart';

import '../models.dart';
import '../session_controller.dart';
import '../theme.dart';
import '../widgets.dart';
import 'app_shell.dart';

class DashboardScreen extends StatelessWidget {
  const DashboardScreen({super.key, required this.controller});

  final ZenomController controller;

  @override
  Widget build(BuildContext context) {
    final workspace = controller.workspace;
    final activeEvidence = workspace.evidence
        .where((item) => item.storageStatus != 'deleted')
        .length;
    final pending = workspace.evidence
        .where((item) => !<String>{'uploaded', 'already_exists', 'deleted'}
            .contains(item.storageStatus))
        .length;
    return RefreshIndicator(
      onRefresh: controller.refreshAll,
      color: ZenomColors.accent,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 20, 16, 32),
        children: <Widget>[
          _PageHeader(
            eyebrow: 'YOUR PRIVATE WORKSPACE',
            title: 'A little more clarity, one step at a time.',
            lede:
                'Keep your records organized at your own pace. Nothing here requires you to take the next step before you are ready.',
            actions: <Widget>[
              OutlinedButton.icon(
                  onPressed:
                      controller.busy ? null : () => _showCreateCase(context),
                  icon: const Icon(Icons.add, size: 16),
                  label: const Text('New case')),
              ElevatedButton.icon(
                  onPressed: () => _navigateEvidence(context),
                  icon: const Icon(Icons.upload_outlined, size: 16),
                  label: const Text('Add evidence')),
            ],
          ),
          if (controller.workspaceLoading && workspace.cases.isEmpty)
            const Padding(
                padding: EdgeInsets.only(bottom: 14),
                child:
                    LoadingState(message: 'Loading your protected workspace…')),
          if (!controller.canOperate)
            const ZenomNotice(
                message:
                    'Sign in to load or change your protected case records. The product boundaries remain visible while signed out.',
                type: NoticeType.info),
          _WelcomePanel(
              controller: controller,
              onCreateCase: () => _showCreateCase(context)),
          const SizedBox(height: 14),
          _MetricsRow(
              cases: workspace.cases.length,
              evidence: activeEvidence,
              timeline: workspace.timeline.length),
          const SizedBox(height: 16),
          LayoutBuilder(
            builder: (context, constraints) {
              final stacked = constraints.maxWidth < 680;
              final children = <Widget>[
                _RecentCasesPanel(
                    controller: controller,
                    onCreateCase: () => _showCreateCase(context)),
                _RecentActivityPanel(workspace: workspace),
              ];
              return stacked
                  ? Column(children: <Widget>[
                      children[0],
                      const SizedBox(height: 14),
                      children[1]
                    ])
                  : Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                          Expanded(child: children[0]),
                          const SizedBox(width: 14),
                          Expanded(child: children[1])
                        ]);
            },
          ),
          const SizedBox(height: 20),
          const Text('What would help right now?',
              style: TextStyle(
                  fontSize: 16,
                  fontWeight: FontWeight.w700,
                  letterSpacing: -0.2)),
          const SizedBox(height: 5),
          const Text(
              'Choose one small next step. You can return whenever you need.',
              style: TextStyle(color: ZenomColors.muted, fontSize: 12)),
          const SizedBox(height: 12),
          _QuickActionList(
              onEvidence: () => _navigateEvidence(context),
              onTimeline: () => _navigate(context, AppSection.timeline),
              onSafePath: () => _navigate(context, AppSection.safepath)),
          if (pending > 0) ...<Widget>[
            const SizedBox(height: 14),
            ZenomNotice(
                message:
                    'Review needed. $pending evidence record${pending == 1 ? '' : 's'} still need${pending == 1 ? 's' : ''} storage verification before they can be described as stored and verified.',
                type: NoticeType.warning),
          ],
        ],
      ),
    );
  }

  void _navigateEvidence(BuildContext context) =>
      _navigate(context, AppSection.evidence);

  void _navigate(BuildContext context, AppSection section) =>
      AppShellScope.of(context).navigate(section);

  Future<void> _showCreateCase(BuildContext context) async {
    final title = TextEditingController();
    final description = TextEditingController();
    var saving = false;
    String? error;
    await showDialog<void>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          title: const Text('Create a case'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: <Widget>[
                const Align(
                    alignment: Alignment.centerLeft,
                    child: Text(
                        'Use a neutral label if someone else might see your screen. You can add context later.',
                        style: TextStyle(
                            color: ZenomColors.muted,
                            fontSize: 11,
                            height: 1.5))),
                const SizedBox(height: 16),
                if (error != null) ...<Widget>[
                  ZenomNotice(message: error!, type: NoticeType.error),
                  const SizedBox(height: 4)
                ],
                FieldLabel(
                    label: 'Case title',
                    hint:
                        'Use a neutral title that helps you recognize the record later.',
                    child: TextField(
                        controller: title,
                        enabled: !saving,
                        onChanged: (_) => setDialogState(() {}),
                        textCapitalization: TextCapitalization.sentences,
                        decoration: const InputDecoration(
                            hintText: 'e.g. Repeated contact record'))),
                FieldLabel(
                    label: 'Context (optional)',
                    child: TextField(
                        controller: description,
                        enabled: !saving,
                        minLines: 3,
                        maxLines: 5,
                        textCapitalization: TextCapitalization.sentences,
                        decoration: const InputDecoration(
                            hintText:
                                'Your words, not an automated conclusion.'))),
              ],
            ),
          ),
          actions: <Widget>[
            TextButton(
                onPressed: saving ? null : () => Navigator.pop(dialogContext),
                child: const Text('Cancel')),
            ElevatedButton(
              onPressed: saving || title.text.trim().isEmpty
                  ? null
                  : () async {
                      setDialogState(() {
                        saving = true;
                        error = null;
                      });
                      final created = await controller.createCase(
                          title: title.text, description: description.text);
                      if (!dialogContext.mounted) return;
                      if (created) {
                        Navigator.pop(dialogContext);
                      } else {
                        setDialogState(() {
                          saving = false;
                          error = controller.notice?.message ??
                              'The case could not be created.';
                        });
                      }
                    },
              child: Text(saving ? 'Saving…' : 'Create case'),
            ),
          ],
        ),
      ),
    );
    title.dispose();
    description.dispose();
  }
}

class _PageHeader extends StatelessWidget {
  const _PageHeader(
      {required this.eyebrow,
      required this.title,
      required this.lede,
      required this.actions});

  final String eyebrow;
  final String title;
  final String lede;
  final List<Widget> actions;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Eyebrow(eyebrow),
          Text(title,
              style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                  fontWeight: FontWeight.w600,
                  letterSpacing: -0.8,
                  height: 1.15)),
          const SizedBox(height: 9),
          Text(lede,
              style: const TextStyle(
                  color: ZenomColors.muted, fontSize: 13, height: 1.6)),
          const SizedBox(height: 15),
          Wrap(spacing: 8, runSpacing: 8, children: actions),
        ],
      ),
    );
  }
}

class _WelcomePanel extends StatelessWidget {
  const _WelcomePanel({required this.controller, required this.onCreateCase});

  final ZenomController controller;
  final VoidCallback onCreateCase;

  @override
  Widget build(BuildContext context) {
    final hasCase = controller.selectedCase != null;
    return Container(
      padding: const EdgeInsets.all(19),
      decoration: BoxDecoration(
        color: const Color(0xFFF0F3ED),
        border: Border.all(color: const Color(0xFFE4E9E1)),
        borderRadius: BorderRadius.circular(13),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                const Eyebrow('A PLACE TO BEGIN'),
                Text(
                    hasCase
                        ? 'Your records, brought into focus.'
                        : 'Nothing to organize just yet.',
                    style: const TextStyle(
                        fontSize: 19,
                        fontWeight: FontWeight.w600,
                        letterSpacing: -0.5,
                        height: 1.2)),
                const SizedBox(height: 8),
                Text(
                    hasCase
                        ? 'Collect what happened, keep original records together, and decide what—if anything—you want to do next. You remain in control of every step.'
                        : 'You can begin with one case label, keep an original record, or explore how CaseSaathi works. There is no need to fill every section now.',
                    style: const TextStyle(
                        color: Color(0xFF687267), fontSize: 12, height: 1.6)),
                const SizedBox(height: 14),
                ElevatedButton.icon(
                  onPressed: () => hasCase
                      ? AppShellScope.of(context).navigate(AppSection.evidence)
                      : onCreateCase(),
                  icon:
                      Icon(hasCase ? Icons.arrow_forward : Icons.add, size: 15),
                  label: Text(hasCase
                      ? 'Continue your case'
                      : 'Create your first case'),
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          const SizedBox(width: 64, height: 120, child: _OrbitArt()),
        ],
      ),
    );
  }
}

class _OrbitArt extends StatelessWidget {
  const _OrbitArt();

  @override
  Widget build(BuildContext context) {
    return Stack(
      alignment: Alignment.center,
      children: <Widget>[
        Container(
            width: 112,
            height: 112,
            decoration: BoxDecoration(
                shape: BoxShape.circle,
                border: Border.all(color: const Color(0xFFD5E0D4)))),
        Container(
            width: 75,
            height: 75,
            decoration: BoxDecoration(
                shape: BoxShape.circle,
                border: Border.all(color: const Color(0xFFDCE6DC)))),
        Container(
            width: 43,
            height: 43,
            decoration: BoxDecoration(
                shape: BoxShape.circle,
                border: Border.all(color: const Color(0xFFCFDDD0)))),
        Container(
            width: 27,
            height: 38,
            decoration: BoxDecoration(
                color: Colors.white24,
                border: Border.all(color: const Color(0xFF759781)),
                borderRadius: const BorderRadius.only(
                    topLeft: Radius.circular(25),
                    bottomRight: Radius.circular(25))),
            transform: Matrix4.rotationZ(.35)),
        Positioned(
            top: 3,
            right: 3,
            child: Container(
                width: 11,
                height: 11,
                decoration: BoxDecoration(
                    color: const Color(0xFF6E9279),
                    shape: BoxShape.circle,
                    border:
                        Border.all(color: const Color(0xFFE0EADF), width: 3)))),
      ],
    );
  }
}

class _MetricsRow extends StatelessWidget {
  const _MetricsRow(
      {required this.cases, required this.evidence, required this.timeline});

  final int cases;
  final int evidence;
  final int timeline;

  @override
  Widget build(BuildContext context) {
    final metrics = <({IconData icon, String value, String label})>[
      (
        icon: Icons.description_outlined,
        value: cases.toString().padLeft(2, '0'),
        label: 'Private case records'
      ),
      (
        icon: Icons.folder_outlined,
        value: evidence.toString().padLeft(2, '0'),
        label: 'Evidence items'
      ),
      (
        icon: Icons.schedule_outlined,
        value: timeline.toString().padLeft(2, '0'),
        label: 'Timeline entries'
      ),
    ];
    return Row(
      children: metrics
          .map(
            (metric) => Expanded(
              child: Container(
                margin: EdgeInsets.only(right: metric == metrics.last ? 0 : 7),
                padding: const EdgeInsets.all(11),
                decoration: BoxDecoration(
                  color: Colors.white,
                  border: Border.all(color: ZenomColors.line),
                  borderRadius: BorderRadius.circular(11),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    Container(
                      width: 29,
                      height: 29,
                      decoration: BoxDecoration(
                        color: ZenomColors.surfaceSoft,
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: Icon(metric.icon,
                          size: 17, color: ZenomColors.accent),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      metric.value,
                      style: const TextStyle(
                        fontSize: 20,
                        fontWeight: FontWeight.w700,
                        letterSpacing: -0.6,
                      ),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      metric.label,
                      style: const TextStyle(
                        color: ZenomColors.muted,
                        fontSize: 10,
                        height: 1.35,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          )
          .toList(),
    );
  }
}

class _RecentCasesPanel extends StatelessWidget {
  const _RecentCasesPanel(
      {required this.controller, required this.onCreateCase});

  final ZenomController controller;
  final VoidCallback onCreateCase;

  @override
  Widget build(BuildContext context) {
    final cases = [...controller.workspace.cases]..sort((a, b) =>
        (b.updatedAt ?? b.createdAt ?? DateTime(0))
            .compareTo(a.updatedAt ?? a.createdAt ?? DateTime(0)));
    final recent = cases.take(5).toList();
    return ZenomPanel(
      title: 'Recent cases',
      trailing: TextButton(
          onPressed: controller.busy ? null : onCreateCase,
          child: const Text('Create case')),
      child: Column(
        children: <Widget>[
          const Align(
              alignment: Alignment.centerLeft,
              child: Text('Neutral labels keep sensitive details out of view.',
                  style: TextStyle(color: ZenomColors.muted, fontSize: 11))),
          const SizedBox(height: 9),
          if (recent.isEmpty)
            const EmptyState(
                title: 'No cases yet',
                message: 'Create a private case when you are ready.')
          else
            ...recent.map((item) => _caseRow(context, item)),
        ],
      ),
    );
  }

  Widget _caseRow(BuildContext context, CaseRecord item) {
    final incidents = controller.workspace.incidents
        .where((incident) => incident.caseId == item.id)
        .length;
    final evidence = controller.workspace.evidence
        .where((record) =>
            record.caseId == item.id && record.storageStatus != 'deleted')
        .length;
    final selected = controller.selectedCase?.id == item.id;
    return InkWell(
      onTap: () => controller.selectCase(item.id),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 10),
        child: Row(
          children: <Widget>[
            Container(
                width: 36,
                height: 36,
                decoration: BoxDecoration(
                    color: const Color(0xFFFAFBF8),
                    border: Border.all(color: ZenomColors.line),
                    borderRadius: BorderRadius.circular(9)),
                child: const Icon(Icons.description_outlined,
                    size: 18, color: Color(0xFF657460))),
            const SizedBox(width: 10),
            Expanded(
                child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                  Text(item.title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                          fontSize: 12, fontWeight: FontWeight.w700)),
                  const SizedBox(height: 3),
                  Text(
                      '${item.id.substring(0, item.id.length > 8 ? 8 : item.id.length)} · $incidents incidents · $evidence items',
                      style: const TextStyle(
                          color: ZenomColors.muted, fontSize: 10))
                ])),
            ZenomTag(
                label: selected ? 'In progress' : 'Review',
                color: selected ? ZenomColors.green : ZenomColors.muted,
                background: selected
                    ? const Color(0xFFEDF4ED)
                    : ZenomColors.surfaceSoft),
            const SizedBox(width: 5),
            const Icon(Icons.arrow_forward,
                size: 15, color: ZenomColors.accent),
          ],
        ),
      ),
    );
  }
}

class _RecentActivityPanel extends StatelessWidget {
  const _RecentActivityPanel({required this.workspace});

  final WorkspaceData workspace;

  @override
  Widget build(BuildContext context) {
    final items = <({String label, DateTime? at, String detail})>[
      ...workspace.incidents.map((item) => (
            label: item.title,
            at: item.createdAt ?? item.occurredAt,
            detail: item.occurrenceCertainty
          )),
      ...workspace.timeline.map((item) => (
            label: item.label,
            at: item.createdAt ?? item.happenedAt,
            detail: item.certainty
          )),
      ...workspace.evidence.map((item) => (
            label: item.originalFilename,
            at: item.importedAt ?? item.createdAt,
            detail: storageStatusCopy(item.storageStatus).label
          )),
    ]..sort((a, b) => (b.at ?? DateTime(0)).compareTo(a.at ?? DateTime(0)));
    return ZenomPanel(
      title: 'Recent activity',
      trailing: TextButton(
          onPressed: () =>
              AppShellScope.of(context).navigate(AppSection.timeline),
          child: const Text('View timeline')),
      child: Column(
        children: <Widget>[
          const Align(
              alignment: Alignment.centerLeft,
              child: Text('A simple history of recent changes.',
                  style: TextStyle(color: ZenomColors.muted, fontSize: 11))),
          const SizedBox(height: 12),
          if (items.isEmpty)
            const EmptyState(
                title: 'No recent activity',
                message:
                    'Activity will appear after you add an incident, event, or original.')
          else
            ...items.take(4).map((item) => Padding(
                padding: const EdgeInsets.only(bottom: 12),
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
                                color: const Color(0xFF8AAB91), width: 2)),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                          child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: <Widget>[
                            Text(item.label,
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                    fontSize: 12, fontWeight: FontWeight.w600)),
                            const SizedBox(height: 2),
                            Text(
                                '${formatDate(item.at, fallback: 'Recently')} · ${item.detail}',
                                style: const TextStyle(
                                    color: ZenomColors.muted, fontSize: 10))
                          ]))
                    ]))),
        ],
      ),
    );
  }
}

class _QuickActionList extends StatelessWidget {
  const _QuickActionList(
      {required this.onEvidence,
      required this.onTimeline,
      required this.onSafePath});

  final VoidCallback onEvidence;
  final VoidCallback onTimeline;
  final VoidCallback onSafePath;

  @override
  Widget build(BuildContext context) {
    final actions =
        <({IconData icon, String title, String detail, VoidCallback onTap})>[
      (
        icon: Icons.upload_outlined,
        title: 'Add a record',
        detail: 'Keep an original file with your case',
        onTap: onEvidence
      ),
      (
        icon: Icons.schedule_outlined,
        title: 'Review the timeline',
        detail: 'See events in chronological order',
        onTap: onTimeline
      ),
      (
        icon: Icons.shield_outlined,
        title: 'Explore SafePath',
        detail: 'Find general, source-led information',
        onTap: onSafePath
      ),
    ];
    return Column(
      children: actions
          .map(
            (item) => Padding(
              padding: const EdgeInsets.only(bottom: 9),
              child: InkWell(
                onTap: item.onTap,
                borderRadius: BorderRadius.circular(9),
                child: Container(
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: Colors.white,
                    border: Border.all(color: ZenomColors.line),
                    borderRadius: BorderRadius.circular(9),
                  ),
                  child: Row(
                    children: <Widget>[
                      Container(
                        width: 34,
                        height: 34,
                        decoration: BoxDecoration(
                          color: ZenomColors.surfaceSoft,
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: Icon(item.icon,
                            color: ZenomColors.accent, size: 17),
                      ),
                      const SizedBox(width: 11),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: <Widget>[
                            Text(
                              item.title,
                              style: const TextStyle(
                                  fontSize: 12, fontWeight: FontWeight.w700),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              item.detail,
                              style: const TextStyle(
                                  color: ZenomColors.muted, fontSize: 10),
                            ),
                          ],
                        ),
                      ),
                      const Icon(Icons.arrow_forward,
                          size: 15, color: ZenomColors.mutedLight),
                    ],
                  ),
                ),
              ),
            ),
          )
          .toList(),
    );
  }
}
