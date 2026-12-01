import 'package:flutter/material.dart';

import '../notification_controller.dart';
import '../notification_models.dart';
import '../session_controller.dart';
import '../theme.dart';
import '../widgets.dart';
import 'emergency_location_widgets.dart';

class LockedNotificationView extends StatelessWidget {
  const LockedNotificationView({super.key});

  @override
  Widget build(BuildContext context) {
    return ZenomPanel(
      eyebrow: 'PRIVATE INBOX',
      title: 'Unlock to view notifications',
      child: const Text(
        'Notification history and delivery details stay unavailable until the app PIN unlocks the authenticated workspace.',
        style: TextStyle(color: ZenomColors.muted, fontSize: 12, height: 1.55),
      ),
    );
  }
}

class NotificationScreen extends StatefulWidget {
  const NotificationScreen({super.key, required this.controller});

  final ZenomController controller;

  @override
  State<NotificationScreen> createState() => _NotificationScreenState();
}

class _NotificationScreenState extends State<NotificationScreen> {
  NotificationController get notifications => widget.controller.notifications;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !notifications.canOperate) return;
      notifications.refreshInbox();
      notifications.refreshPreferences();
    });
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: notifications,
      builder: (context, _) {
        if (!notifications.canOperate) {
          return ListView(
            padding: const EdgeInsets.fromLTRB(16, 20, 16, 32),
            children: const <Widget>[LockedNotificationView()],
          );
        }
        return ListView(
          padding: const EdgeInsets.fromLTRB(16, 20, 16, 32),
          children: <Widget>[
            const Eyebrow('PRIVATE INBOX'),
            Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: <Widget>[
                Expanded(
                  child: Text(
                    'Notifications',
                    style: TextStyle(
                      fontSize: 24,
                      fontWeight: FontWeight.w600,
                      letterSpacing: -0.8,
                      color: ZenomColors.ink,
                    ),
                  ),
                ),
                if (notifications.page.unreadCount > 0)
                  Row(children: <Widget>[
                    CapabilityBadge('${notifications.page.unreadCount} unread',
                        compact: true),
                    const SizedBox(width: 6),
                    TextButton(
                        onPressed: notifications.markAllRead,
                        child: const Text('Mark all read')),
                  ]),
              ],
            ),
            const SizedBox(height: 8),
            const Text(
              'History is stored by the authenticated owner inbox. Push alerts remain generic and never include case details.',
              style: TextStyle(
                  color: ZenomColors.muted, fontSize: 13, height: 1.6),
            ),
            const SizedBox(height: 18),
            if (notifications.foregroundNotice != null)
              ZenomNotice(
                message: notifications.foregroundNotice!,
                type: NoticeType.info,
                icon: Icons.notifications_none,
              ),
            _buildPushSetup(),
            const SizedBox(height: 14),
            _buildInbox(),
          ],
        );
      },
    );
  }

  Widget _buildPushSetup() {
    return ZenomPanel(
      eyebrow: 'IN-APP DELIVERY',
      title: 'Trusted Circle alerts stay inside CaseSaathi',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          const Text(
              'No SMS, WhatsApp, email, or push delivery is attempted. Linked recipients authenticate in CaseSaathi and review event-specific alerts in their private inbox.',
              style: TextStyle(
                  color: ZenomColors.muted, fontSize: 11, height: 1.5)),
        ],
      ),
    );
  }

  Widget _buildInbox() {
    if (notifications.loading && notifications.page.notifications.isEmpty) {
      return const ZenomPanel(
        eyebrow: 'HISTORY',
        title: 'Owner inbox',
        child: LoadingState(message: 'Loading notification history…'),
      );
    }
    if (notifications.error != null &&
        notifications.page.notifications.isEmpty) {
      return ZenomPanel(
        eyebrow: 'HISTORY',
        title: 'Owner inbox',
        child: ErrorState(
          message: notifications.error!,
          onRetry: notifications.refreshInbox,
        ),
      );
    }
    final items = notifications.page.notifications;
    return ZenomPanel(
      eyebrow: 'HISTORY',
      title: 'Owner inbox',
      trailing: IconButton(
        tooltip: 'Refresh inbox',
        icon: const Icon(Icons.refresh, size: 19),
        onPressed: notifications.loading ? null : notifications.refreshInbox,
      ),
      child: items.isEmpty
          ? const EmptyState(
              title: 'No notifications yet',
              message:
                  'New owner notifications will appear here after the backend records them.',
            )
          : Column(
              children: <Widget>[
                ...items.map(_notificationTile),
                if (notifications.hasMore)
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: OutlinedButton(
                      onPressed: notifications.loadingMore
                          ? null
                          : notifications.loadMore,
                      child: Text(notifications.loadingMore
                          ? 'Loading…'
                          : 'Load older notifications'),
                    ),
                  ),
              ],
            ),
    );
  }

  Widget _notificationTile(NotificationRecord item) {
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: item.isRead ? Colors.white : const Color(0xFFF0F5EE),
        border: Border.all(color: const Color(0xFFE2E8DF)),
        borderRadius: BorderRadius.circular(9),
      ),
      child: InkWell(
        onTap: item.isRead ? null : () => notifications.markRead(item.id),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                Expanded(
                  child: Text(
                    item.title,
                    style: const TextStyle(
                        fontSize: 12, fontWeight: FontWeight.w700),
                  ),
                ),
                if (!item.isRead)
                  const CapabilityBadge('unread', compact: true),
              ],
            ),
            const SizedBox(height: 5),
            Text(item.body,
                style: const TextStyle(
                    color: ZenomColors.muted, fontSize: 11, height: 1.5)),
            const SizedBox(height: 7),
            Text(
              _dateLabel(item.createdAt),
              style:
                  const TextStyle(color: ZenomColors.mutedLight, fontSize: 10),
            ),
            if (item.referenceCode != null) ...<Widget>[
              const SizedBox(height: 4),
              Text('Reference ${item.referenceCode}',
                  style: const TextStyle(
                      color: ZenomColors.mutedLight,
                      fontSize: 10,
                      fontFamily: 'monospace')),
            ],
            if (_locationLabel(item) case final label?) ...<Widget>[
              const SizedBox(height: 6),
              Text(label,
                  key: Key('notification-location-${item.id}'),
                  style: const TextStyle(
                      color: ZenomColors.inkSecondary,
                      fontSize: 10,
                      height: 1.5)),
              if (item.mapsUrl case final url?)
                MapsLinkButton(controller: widget.controller, url: url),
            ],
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 6,
              children: <Widget>[
                if (!item.isAcknowledged)
                  OutlinedButton(
                    onPressed: () => notifications.acknowledge(item.id),
                    child: const Text('Acknowledge'),
                  ),
                OutlinedButton(
                  onPressed: () => _showDeliveries(item),
                  child: const Text('Delivery status'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _showDeliveries(NotificationRecord item) async {
    final result = await notifications.loadDeliveries(item.id);
    if (!mounted) return;
    await showModalBottomSheet<void>(
      context: context,
      builder: (context) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(18),
          child: result.isEmpty
              ? Text(notifications.deliveriesError ??
                  'No delivery attempts are available.')
              : ListView(
                  shrinkWrap: true,
                  children: result
                      .map((delivery) => ListTile(
                            dense: true,
                            title: Text(delivery.channel),
                            subtitle: Text(
                                '${delivery.status} · ${delivery.attemptCount} attempt(s)'),
                            trailing: delivery.errorCode == null
                                ? null
                                : CapabilityBadge(delivery.errorCode!,
                                    compact: true),
                          ))
                      .toList(),
                ),
        ),
      ),
    );
  }

  String _dateLabel(DateTime? value) {
    if (value == null) return 'Time unavailable';
    final local = value.toLocal();
    final text = local.toIso8601String();
    return text.length >= 16
        ? text.substring(0, 16).replaceFirst('T', ' · ')
        : text;
  }

  String? _locationLabel(NotificationRecord item) {
    switch (item.locationStatus) {
      case 'available':
        if (item.mapsUrl == null) {
          return 'Location: no usable coordinates were recorded.';
        }
        final accuracy = item.accuracyMeters;
        return <String>[
          'Location shared: ${item.latitude!.toStringAsFixed(5)}, ${item.longitude!.toStringAsFixed(5)}',
          if (accuracy != null) '±${accuracy.round()} m',
          if (item.locationCapturedAt != null)
            'captured ${_dateLabel(item.locationCapturedAt)}',
          if (item.locationStale) 'recent snapshot, not live',
        ].join(' · ');
      case 'permission_denied':
        return 'Location: not shared (location sharing is off for this account).';
      case 'unavailable':
        return 'Location: unavailable when the emergency was recorded.';
      default:
        return null;
    }
  }
}
