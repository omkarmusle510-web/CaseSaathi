import 'package:flutter/material.dart';

import '../session_controller.dart';
import '../theme.dart';
import '../widgets.dart';
import 'app_shell.dart';

class PrivacyScreen extends StatefulWidget {
  const PrivacyScreen(
      {super.key, required this.controller, required this.onNavigate});

  final ZenomController controller;
  final VoidCallback onNavigate;

  @override
  State<PrivacyScreen> createState() => _PrivacyScreenState();
}

class _PrivacyScreenState extends State<PrivacyScreen> {
  bool _privacyPreview = true;
  bool _discreetNotifications = true;
  bool _securityNote = false;

  @override
  Widget build(BuildContext context) {
    final session = widget.controller.session;
    final storage = widget.controller.storageStatus;
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 20, 16, 32),
      children: <Widget>[
        const Eyebrow('WORKSPACE'),
        Text('Privacy & Account',
            style: Theme.of(context)
                .textTheme
                .headlineSmall
                ?.copyWith(fontWeight: FontWeight.w600, letterSpacing: -0.8)),
        const SizedBox(height: 8),
        const Text(
            'Choose how much appears on screen, understand what CaseSaathi can and cannot protect, and keep administrative controls separate.',
            style:
                TextStyle(color: ZenomColors.muted, fontSize: 13, height: 1.6)),
        const SizedBox(height: 19),
        ZenomPanel(
          title: 'Discreet use',
          trailing: const Icon(Icons.visibility_outlined,
              color: ZenomColors.accent, size: 20),
          child: Column(children: <Widget>[
            _SettingRow(
                title: 'Privacy-conscious previews',
                detail:
                    'Prefer neutral case labels and avoid showing case detail in crowded views.',
                value: _privacyPreview,
                onChanged: (value) => setState(() => _privacyPreview = value)),
            _SettingRow(
                title: 'Discreet notifications',
                detail:
                    'Prefer generic notification text over incident descriptions. Notification delivery is not connected here.',
                value: _discreetNotifications,
                onChanged: (value) =>
                    setState(() => _discreetNotifications = value)),
          ]),
        ),
        const SizedBox(height: 14),
        ZenomPanel(
          title: 'Session and security',
          trailing: const Icon(Icons.lock_outline,
              color: ZenomColors.accent, size: 20),
          child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                _SettingRow(
                    title: 'Authenticated session',
                    detail: session?.user.email ??
                        'No authenticated session. Sign in from the top bar to use protected case operations.',
                    trailing: CapabilityBadge(
                        session == null ? 'authorization_required' : 'ready',
                        compact: true)),
                _SettingRow(
                    title: 'Trusted Circle (Optional)',
                    detail:
                        'Trusted Circle is optional. Manage email invitations, pending in-app requests, and linked contacts for event-specific emergency notifications without granting workspace access.',
                    trailing: OutlinedButton(
                        onPressed: () => AppShellScope.of(context)
                            .navigate(AppSection.trustedCircle),
                        child: const Text('Manage'))),
                _SettingRow(
                    title: 'Workspace pause',
                    detail:
                        'Quick exit changes the visible screen only. It does not clear browser history, downloads, cached files, or protect content at the operating-system level.',
                    trailing: OutlinedButton(
                        onPressed: () =>
                            setState(() => _securityNote = !_securityNote),
                        child: Text(_securityNote
                            ? 'Hide boundary'
                            : 'Review boundary'))),
                if (_securityNote)
                  const Padding(
                      padding: EdgeInsets.only(top: 3),
                      child: ZenomNotice(
                          message:
                              'The native app can pause this visible workspace, but it cannot erase operating-system history, downloads, screenshots, or other device-level traces.',
                          type: NoticeType.warning)),
              ]),
        ),
        const SizedBox(height: 14),
        ZenomPanel(
          eyebrow: 'ACCOUNT',
          title: session?.user.email ?? 'No authenticated account',
          child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                const Text(
                    'Magic-link authentication restores the Supabase session on this device. Protected case operations remain subject to backend ownership checks and RLS.',
                    style: TextStyle(
                        color: ZenomColors.muted, fontSize: 11, height: 1.55)),
                const SizedBox(height: 13),
                OutlinedButton.icon(
                    onPressed: widget.controller.signOut,
                    icon: const Icon(Icons.logout, size: 16),
                    label: const Text('Sign out')),
              ]),
        ),
        const SizedBox(height: 14),
        ZenomPanel(
          eyebrow: 'STORAGE BOUNDARY',
          title: 'Provider state is backend-reported',
          child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                if (widget.controller.storageError != null)
                  ErrorState(
                      message: widget.controller.storageError!,
                      onRetry: widget.controller.refreshStorageStatus),
                if (storage == null && widget.controller.storageError == null)
                  const LoadingState(
                      message: 'Checking authenticated storage status…'),
                if (storage != null) ...<Widget>[
                  _snapshot(
                      'Private CaseSaathi storage',
                      capabilityLabel(
                          storage.defaultStorage?.status ?? 'unavailable')),
                  _snapshot(
                      'External routing',
                      storage.externalRouting.enabledByPolicy
                          ? capabilityLabel(storage.externalRouting.status)
                          : 'Disabled by policy'),
                  _snapshot(
                      'Privacy policy',
                      storage.externalRouting.privacyPolicyId ??
                          'Not returned'),
                ],
                const SizedBox(height: 5),
                const Text(
                    'Secrets and provider credentials are never displayed in this client.',
                    style:
                        TextStyle(color: ZenomColors.mutedLight, fontSize: 10)),
              ]),
        ),
      ],
    );
  }

  Widget _snapshot(String label, String value) {
    return Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Row(children: <Widget>[
          SizedBox(
              width: 125,
              child: Text(label,
                  style:
                      const TextStyle(color: ZenomColors.muted, fontSize: 11))),
          Expanded(
              child: Text(value,
                  style: const TextStyle(
                      fontSize: 11, fontWeight: FontWeight.w600)))
        ]));
  }
}

class _SettingRow extends StatelessWidget {
  const _SettingRow(
      {required this.title,
      required this.detail,
      this.value,
      this.onChanged,
      this.trailing});

  final String title;
  final String detail;
  final bool? value;
  final ValueChanged<bool>? onChanged;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(vertical: 13),
      decoration: const BoxDecoration(
          border: Border(top: BorderSide(color: Color(0xFFEDF0E9)))),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: <Widget>[
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                Text(title,
                    style: const TextStyle(
                        fontSize: 12, fontWeight: FontWeight.w700)),
                const SizedBox(height: 4),
                Text(detail,
                    style: const TextStyle(
                        color: ZenomColors.muted, fontSize: 11, height: 1.5)),
              ],
            ),
          ),
          if (trailing != null) ...<Widget>[
            const SizedBox(width: 10),
            trailing!,
          ] else if (value != null) ...<Widget>[
            const SizedBox(width: 10),
            Switch(value: value!, onChanged: onChanged),
          ],
        ],
      ),
    );
  }
}
