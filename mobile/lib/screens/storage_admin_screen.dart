import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../models.dart';
import '../session_controller.dart';
import '../theme.dart';
import '../widgets.dart';

class StorageAdminScreen extends StatelessWidget {
  const StorageAdminScreen({super.key, required this.controller});

  final ZenomController controller;

  @override
  Widget build(BuildContext context) {
    final status = controller.storageStatus;
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 20, 16, 32),
      children: <Widget>[
        const Eyebrow('SETTINGS / STORAGE'),
        Text('Storage Administration',
            style: Theme.of(context)
                .textTheme
                .headlineSmall
                ?.copyWith(fontWeight: FontWeight.w600, letterSpacing: -0.8)),
        const SizedBox(height: 8),
        const Text(
            'A separate administrative view for connection health and authorization state. Controls are guarded by the backend capability check.',
            style:
                TextStyle(color: ZenomColors.muted, fontSize: 13, height: 1.6)),
        const SizedBox(height: 19),
        if (controller.storageLoading ||
            (status == null && controller.storageError == null))
          const ZenomPanel(
              eyebrow: 'ACCESS CHECK',
              title: 'Waiting for backend status',
              child: LoadingState(
                  message: 'Checking authenticated storage capability…'))
        else if (controller.storageError != null)
          ZenomPanel(
              eyebrow: 'ACCESS CHECK',
              title: 'Status unavailable',
              child: ErrorState(
                  message: controller.storageError!,
                  onRetry: controller.refreshStorageStatus))
        else if (status?.adminCapability?.allowed != true)
          const ZenomPanel(
              eyebrow: 'FORBIDDEN / UNAVAILABLE',
              title: 'No administration capability',
              child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    ZenomNotice(
                        message:
                            'Not granted by backend. No privileged provider controls are rendered for this account.',
                        type: NoticeType.warning),
                    Text(
                        'Storage Administration is limited to accounts with an active backend storage administrator authorization.',
                        style: TextStyle(
                            color: ZenomColors.muted,
                            fontSize: 11,
                            height: 1.5))
                  ]))
        else
          _authorizedView(context, status!),
      ],
    );
  }

  Widget _authorizedView(BuildContext context, StorageStatus status) {
    final providers = status.providers
        .where((provider) => provider.id != 'supabase_storage')
        .toList();
    return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          const ZenomNotice(
              message:
                  'Admin-only surface. Provider authorization and role checks are enforced by the server; hiding this view in navigation is not access control.',
              type: NoticeType.warning,
              icon: Icons.shield_outlined),
          Container(
              padding: const EdgeInsets.all(15),
              decoration: BoxDecoration(
                  color: const Color(0xFFF0F2ED),
                  border: Border.all(color: const Color(0xFFE2E6DE)),
                  borderRadius: BorderRadius.circular(11)),
              child: Row(children: <Widget>[
                Container(
                    width: 37,
                    height: 37,
                    decoration: BoxDecoration(
                        color: ZenomColors.surfaceSoft,
                        borderRadius: BorderRadius.circular(9)),
                    child: const Icon(Icons.shield_outlined,
                        color: ZenomColors.accent, size: 19)),
                const SizedBox(width: 11),
                const Expanded(
                    child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: <Widget>[
                      Text('Storage control plane',
                          style: TextStyle(
                              fontSize: 13, fontWeight: FontWeight.w700)),
                      SizedBox(height: 3),
                      Text(
                          'Secrets and credentials are never displayed in the client.',
                          style:
                              TextStyle(color: ZenomColors.muted, fontSize: 10))
                    ])),
                const ZenomTag(
                    label: 'Backend guarded',
                    color: ZenomColors.green,
                    background: Color(0xFFEDF4ED))
              ])),
          const SizedBox(height: 14),
          ZenomPanel(
            title: 'Storage connections',
            trailing: OutlinedButton(
                onPressed: controller.storageLoading
                    ? null
                    : controller.refreshStorageStatus,
                child: const Text('Refresh status')),
            child: providers.isEmpty
                ? const EmptyState(
                    title: 'No external providers returned',
                    message:
                        'The backend did not expose a Google Drive provider capability for this account.')
                : Column(
                    children: providers
                        .map((provider) => _ProviderRow(
                            provider: provider, controller: controller))
                        .toList()),
          ),
          const SizedBox(height: 14),
          const ZenomPanel(
            eyebrow: 'BOUNDARY',
            title: 'Credentials stay server-side',
            child: Text(
                'Google Drive client secrets, authorization state, and encrypted refresh-token material are handled by the existing Edge Functions. This client only receives capability status and opens the server-returned authorization URL.',
                style: TextStyle(
                    color: ZenomColors.muted, fontSize: 11, height: 1.6)),
          ),
        ]);
  }
}

class _ProviderRow extends StatelessWidget {
  const _ProviderRow({required this.provider, required this.controller});

  final StorageProviderCapability provider;
  final ZenomController controller;

  @override
  Widget build(BuildContext context) {
    final ready = provider.status == 'ready';
    final providerName = provider.id == 'google_drive_pro'
        ? 'CaseSaathi Pro · Google Drive'
        : 'CaseSaathi Plus · Google Drive';
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 15),
      decoration: const BoxDecoration(
        border: Border(top: BorderSide(color: Color(0xFFEDF0E9))),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Container(
                width: 38,
                height: 38,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: const Color(0xFFFAFBF8),
                  border: Border.all(color: ZenomColors.line),
                  borderRadius: BorderRadius.circular(9),
                ),
                child: const Text(
                  'G+',
                  style: TextStyle(
                    color: ZenomColors.accent,
                    fontWeight: FontWeight.w800,
                    fontSize: 11,
                  ),
                ),
              ),
              const SizedBox(width: 11),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    Text(providerName,
                        style: const TextStyle(
                            fontSize: 12, fontWeight: FontWeight.w700)),
                    const SizedBox(height: 4),
                    Text(
                      provider.reason ??
                          'Optional connected storage for policy-approved uploads.',
                      style: const TextStyle(
                          color: ZenomColors.muted, fontSize: 10, height: 1.45),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      'Account: ${provider.accountId ?? 'not available'}',
                      style: const TextStyle(
                          color: ZenomColors.muted, fontSize: 10),
                    ),
                  ],
                ),
              ),
              CapabilityBadge(provider.status, compact: true),
            ],
          ),
          const SizedBox(height: 11),
          Row(
            children: <Widget>[
              Expanded(
                child: Text(
                  capabilityLabel(provider.status),
                  style:
                      const TextStyle(color: ZenomColors.muted, fontSize: 10),
                ),
              ),
              OutlinedButton(
                onPressed: controller.busy
                    ? null
                    : () => ready ? _disconnect(context) : _connect(context),
                child: Text(ready ? 'Disconnect' : 'Connect'),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Future<void> _connect(BuildContext context) async {
    final authorization = await controller.startDriveAuthorization(provider.id);
    if (authorization == null || !context.mounted) return;
    final uri = Uri.tryParse(authorization.authorizationUrl);
    if (uri == null ||
        !await launchUrl(uri, mode: LaunchMode.externalApplication)) {
      controller.setNotice(
          'The authorization URL could not be opened in the external browser.',
          NoticeType.error);
    }
  }

  Future<void> _disconnect(BuildContext context) async {
    final confirmed = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
                title: const Text('Disconnect Google Drive?'),
                content: const Text(
                    'Disconnect this central Google Drive authorization? Future policy-approved external uploads will stop until it is reconnected.'),
                actions: <Widget>[
                  TextButton(
                      onPressed: () => Navigator.pop(context, false),
                      child: const Text('Cancel')),
                  ElevatedButton(
                      onPressed: () => Navigator.pop(context, true),
                      child: const Text('Disconnect'))
                ]));
    if (confirmed == true) await controller.disconnectDrive(provider.id);
  }
}
