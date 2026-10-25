import 'dart:ui';

import 'package:flutter/material.dart';

import '../session_controller.dart';
import '../theme.dart';
import '../widgets.dart';
import 'complaint_screen.dart';
import 'dashboard_screen.dart';
import 'evidence_vault_screen.dart';
import 'privacy_screen.dart';
import 'notification_screen.dart';
import 'safepath_screen.dart';
import 'storage_admin_screen.dart';
import 'timeline_screen.dart';
import 'trusted_circle_screen.dart';

enum AppSection {
  dashboard,
  evidence,
  timeline,
  safepath,
  complaint,
  notifications,
  trustedCircle,
  privacy,
  storageAdmin
}

class AppShellScope extends InheritedWidget {
  const AppShellScope(
      {super.key, required this.navigate, required super.child});

  final ValueChanged<AppSection> navigate;

  static AppShellScope of(BuildContext context) {
    final scope = context.dependOnInheritedWidgetOfExactType<AppShellScope>();
    assert(scope != null, 'AppShellScope is missing above this screen.');
    return scope!;
  }

  @override
  bool updateShouldNotify(AppShellScope oldWidget) =>
      navigate != oldWidget.navigate;
}

class AppShell extends StatefulWidget {
  const AppShell({super.key, required this.controller});

  final ZenomController controller;

  @override
  State<AppShell> createState() => _AppShellState();
}

class _AppShellState extends State<AppShell> {
  AppSection _section = AppSection.dashboard;
  bool _quickExit = false;
  bool _discreetMode = false;

  final _pageKeys = const <AppSection, String>{
    AppSection.dashboard: 'dashboard',
    AppSection.evidence: 'evidence',
    AppSection.timeline: 'timeline',
    AppSection.safepath: 'safepath',
    AppSection.complaint: 'complaint',
    AppSection.notifications: 'notifications',
    AppSection.trustedCircle: 'trusted-circle',
    AppSection.privacy: 'privacy',
    AppSection.storageAdmin: 'storage-admin',
  };

  String get _sectionLabel {
    return switch (_section) {
      AppSection.dashboard => 'Dashboard',
      AppSection.evidence => 'Evidence Vault',
      AppSection.timeline => '02 — Incident Timeline',
      AppSection.safepath => 'Zenom SafePath',
      AppSection.complaint => 'Complaint Builder',
      AppSection.notifications => 'Notifications',
      AppSection.trustedCircle => 'Trusted Circle',
      AppSection.privacy => 'Privacy & Account',
      AppSection.storageAdmin => 'Storage Administration',
    };
  }

  int get _bottomIndex {
    return switch (_section) {
      AppSection.dashboard => 0,
      AppSection.evidence => 1,
      AppSection.timeline => 2,
      AppSection.safepath => 3,
      AppSection.complaint => 4,
      _ => 0,
    };
  }

  void _navigate(AppSection section) {
    setState(() {
      _section = section;
      _quickExit = false;
    });
    Navigator.of(context).maybePop();
  }

  bool _pendingOpenScheduled = false;

  void _openPendingNotificationIfReady() {
    final pendingId =
        widget.controller.notifications.takePendingNotificationId();
    if (pendingId == null || !mounted) return;
    setState(() {
      _section = AppSection.notifications;
      _quickExit = false;
    });
  }

  @override
  Widget build(BuildContext context) {
    if (_quickExit) {
      return QuickExitScreen(
          onReturn: () => setState(() => _quickExit = false));
    }
    return AnimatedBuilder(
      animation: widget.controller,
      builder: (context, _) {
        if (widget.controller.notifications.pendingNotificationId != null &&
            _section != AppSection.notifications &&
            !_pendingOpenScheduled) {
          _pendingOpenScheduled = true;
          WidgetsBinding.instance.addPostFrameCallback((_) {
            _pendingOpenScheduled = false;
            _openPendingNotificationIfReady();
          });
        }
        final notice = widget.controller.notice;
        return AppShellScope(
          navigate: _navigate,
          child: Scaffold(
            appBar: AppBar(
              leading: Builder(
                builder: (context) => IconButton(
                  tooltip: 'Open navigation',
                  onPressed: () => Scaffold.of(context).openDrawer(),
                  icon: const Icon(Icons.menu, size: 22),
                ),
              ),
              titleSpacing: 0,
              title: Text(_sectionLabel,
                  style: const TextStyle(
                      fontSize: 14, fontWeight: FontWeight.w700)),
              actions: <Widget>[
                IconButton(
                  tooltip: _discreetMode ? 'Discreet mode on' : 'Discreet mode',
                  onPressed: () =>
                      setState(() => _discreetMode = !_discreetMode),
                  icon: Icon(
                      _discreetMode
                          ? Icons.visibility_off_outlined
                          : Icons.visibility_outlined,
                      size: 20),
                ),
                IconButton(
                  tooltip: 'Quick exit',
                  onPressed: () => setState(() => _quickExit = true),
                  icon: const Icon(Icons.exit_to_app_outlined, size: 20),
                ),
              ],
            ),
            drawer: _buildDrawer(context),
            body: Column(
              children: <Widget>[
                if (notice != null)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
                    child:
                        ZenomNotice(message: notice.message, type: notice.type),
                  ),
                if (widget.controller.workspaceError != null)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
                    child: ZenomNotice(
                      message:
                          '${widget.controller.workspaceError} Tap refresh to try again.',
                      type: NoticeType.warning,
                    ),
                  ),
                Expanded(
                  child: _discreetMode
                      ? ImageFiltered(
                          imageFilter: ImageFilter.blur(sigmaX: 5, sigmaY: 5),
                          child: _buildPage())
                      : _buildPage(),
                ),
              ],
            ),
            bottomNavigationBar: NavigationBar(
              selectedIndex: _bottomIndex,
              onDestinationSelected: (index) => _navigate(<AppSection>[
                AppSection.dashboard,
                AppSection.evidence,
                AppSection.timeline,
                AppSection.safepath,
                AppSection.complaint,
              ][index]),
              destinations: const <NavigationDestination>[
                NavigationDestination(
                    icon: Icon(Icons.grid_view_outlined),
                    selectedIcon: Icon(Icons.grid_view),
                    label: 'Dashboard'),
                NavigationDestination(
                    icon: Icon(Icons.folder_outlined),
                    selectedIcon: Icon(Icons.folder),
                    label: 'Evidence'),
                NavigationDestination(
                    icon: Icon(Icons.schedule_outlined),
                    selectedIcon: Icon(Icons.schedule),
                    label: 'Timeline'),
                NavigationDestination(
                    icon: Icon(Icons.shield_outlined),
                    selectedIcon: Icon(Icons.shield),
                    label: 'SafePath'),
                NavigationDestination(
                    icon: Icon(Icons.description_outlined),
                    selectedIcon: Icon(Icons.description),
                    label: 'Complaint'),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _buildPage() {
    return IndexedStack(
      index: AppSection.values.indexOf(_section),
      children: AppSection.values.map(_buildSection).toList(),
    );
  }

  Widget _buildSection(AppSection section) {
    final controller = widget.controller;
    final page = switch (section) {
      AppSection.dashboard => DashboardScreen(controller: controller),
      AppSection.evidence => EvidenceVaultScreen(controller: controller),
      AppSection.timeline => TimelineScreen(controller: controller),
      AppSection.safepath => SafePathScreen(controller: controller),
      AppSection.complaint => ComplaintScreen(controller: controller),
      AppSection.notifications => NotificationScreen(controller: controller),
      AppSection.trustedCircle => TrustedCircleScreen(controller: controller),
      AppSection.privacy => PrivacyScreen(
          controller: controller,
          onNavigate: () => _navigate(AppSection.dashboard)),
      AppSection.storageAdmin => StorageAdminScreen(controller: controller),
    };
    return KeyedSubtree(key: ValueKey(_pageKeys[section]), child: page);
  }

  Widget _buildDrawer(BuildContext context) {
    final isAdmin =
        widget.controller.storageStatus?.adminCapability?.allowed == true;
    return Drawer(
      backgroundColor: const Color(0xFFFBFBF8),
      child: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            Padding(
                padding: const EdgeInsets.fromLTRB(18, 20, 18, 24),
                child: GestureDetector(
                    onTap: () => _navigate(AppSection.dashboard),
                    child: const ZenomLogo(compact: true))),
            const Padding(
              padding: EdgeInsets.fromLTRB(20, 0, 20, 10),
              child: Text('PRIVATE WORKSPACE',
                  style: TextStyle(
                      color: ZenomColors.mutedLight,
                      fontSize: 10,
                      fontWeight: FontWeight.w800,
                      letterSpacing: 1.1)),
            ),
            ...<({AppSection section, String label, IconData icon})>[
              (
                section: AppSection.dashboard,
                label: 'Dashboard',
                icon: Icons.grid_view_outlined
              ),
              (
                section: AppSection.evidence,
                label: 'Evidence Vault',
                icon: Icons.folder_outlined
              ),
              (
                section: AppSection.timeline,
                label: '02 — Incident Timeline',
                icon: Icons.schedule_outlined
              ),
              (
                section: AppSection.safepath,
                label: 'Zenom SafePath',
                icon: Icons.shield_outlined
              ),
              (
                section: AppSection.complaint,
                label: 'Complaint Builder',
                icon: Icons.description_outlined
              ),
              (
                section: AppSection.notifications,
                label: 'Notifications',
                icon: Icons.notifications_none
              ),
              (
                section: AppSection.trustedCircle,
                label: 'Trusted Circle',
                icon: Icons.people_outline
              ),
            ].map((item) => _drawerItem(item.section, item.label, item.icon)),
            const Spacer(),
            Container(
              margin: const EdgeInsets.fromLTRB(16, 0, 16, 12),
              padding: const EdgeInsets.all(11),
              decoration: BoxDecoration(
                  color: Colors.white,
                  border: Border.all(color: ZenomColors.line),
                  borderRadius: BorderRadius.circular(10)),
              child: const Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  Padding(
                      padding: EdgeInsets.only(top: 4),
                      child: Icon(Icons.circle,
                          size: 7, color: Color(0xFF6F987E))),
                  SizedBox(width: 8),
                  Expanded(
                      child: Text('Private by default\nProtected workspace',
                          style: TextStyle(
                              color: ZenomColors.inkSecondary,
                              fontSize: 11,
                              height: 1.45))),
                ],
              ),
            ),
            _drawerItem(
              AppSection.dashboard,
              'Emergency Button',
              Icons.warning_amber_rounded,
              emergency: true,
              onTap: () => _confirmEmergency(context),
            ),
            _drawerItem(AppSection.privacy, 'Privacy & Account',
                Icons.settings_outlined),
            if (isAdmin)
              _drawerItem(AppSection.storageAdmin, 'Storage Administration',
                  Icons.admin_panel_settings_outlined),
            ListTile(
              dense: true,
              leading: const Icon(Icons.logout, size: 19),
              title: const Text('Sign out',
                  style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
              onTap: widget.controller.signOut,
            ),
            const SizedBox(height: 12),
          ],
        ),
      ),
    );
  }

  Future<void> _confirmEmergency(BuildContext context) async {
    final linked = widget.controller.securityStatus?.contacts
            .where((contact) => contact.recipientLinked)
            .length ??
        0;
    final alertCopy = linked > 0
        ? 'create in-app alerts for your $linked linked Trusted Circle account${linked == 1 ? '' : 's'}'
        : 'not alert anyone, because no Trusted Circle account is linked yet';
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Trigger an emergency event?'),
        content: Text(
            'This device locks immediately. Zenom will create one server-recorded event, attempt one location snapshot under your existing consent, and $alertCopy. Emergency services are not contacted and location is not continuously tracked.'),
        actions: <Widget>[
          TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(false),
              child: const Text('Cancel')),
          ElevatedButton(
              onPressed: () => Navigator.of(dialogContext).pop(true),
              child: const Text('Confirm Emergency')),
        ],
      ),
    );
    if (confirmed == true) await widget.controller.triggerManualEmergency();
  }

  Widget _drawerItem(AppSection section, String label, IconData icon,
      {bool emergency = false, VoidCallback? onTap}) {
    final active = !emergency && _section == section;
    return Builder(
      builder: (context) => ListTile(
        dense: true,
        selected: active,
        selectedTileColor:
            emergency ? const Color(0xFFFFF0EC) : ZenomColors.accentSoft,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
        leading: Icon(icon,
            size: 19,
            color: emergency
                ? const Color(0xFFA84E42)
                : (active ? ZenomColors.accent : ZenomColors.muted)),
        title: Text(label,
            style: TextStyle(
                fontSize: 12,
                fontWeight: active ? FontWeight.w700 : FontWeight.w500,
                color: emergency
                    ? const Color(0xFFA84E42)
                    : active
                        ? ZenomColors.accentDark
                        : ZenomColors.inkSecondary)),
        onTap: onTap ?? () => _navigate(section),
      ),
    );
  }
}

class QuickExitScreen extends StatelessWidget {
  const QuickExitScreen({super.key, required this.onReturn});

  final VoidCallback onReturn;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 600),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  const ZenomLogo(),
                  const SizedBox(height: 38),
                  Text('Workspace paused.',
                      style: Theme.of(context)
                          .textTheme
                          .headlineMedium
                          ?.copyWith(
                              fontWeight: FontWeight.w600,
                              letterSpacing: -0.8)),
                  const SizedBox(height: 10),
                  const Text(
                      'This screen is a neutral pause from the Zenom workspace. It does not clear browser history, downloads, or cached content.',
                      style: TextStyle(
                          color: ZenomColors.muted,
                          fontSize: 13,
                          height: 1.65)),
                  const SizedBox(height: 20),
                  ZenomPanel(
                    title: 'Return when you are ready',
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                        const Text(
                            'Your authenticated case records remain unchanged. Use the button below to return to the current workspace.',
                            style: TextStyle(
                                color: ZenomColors.muted,
                                fontSize: 12,
                                height: 1.55)),
                        const SizedBox(height: 15),
                        ElevatedButton(
                            onPressed: onReturn,
                            child: const Text('Return to Zenom')),
                      ],
                    ),
                  ),
                  const SizedBox(height: 14),
                  const ZenomNotice(
                      message:
                          'Quick exit is a visual workspace control. It is not an operating-system privacy or emergency feature.',
                      type: NoticeType.warning),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
