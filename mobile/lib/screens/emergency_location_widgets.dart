import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../emergency_location.dart';
import '../session_controller.dart';
import '../theme.dart';
import '../widgets.dart';

class MapsLinkButton extends StatelessWidget {
  const MapsLinkButton(
      {super.key, required this.controller, required this.url});

  final ZenomController controller;
  final String url;

  Future<void> _open() async {
    final uri = Uri.parse(url);
    final opened = await controller.runExternalInteraction(
        () => launchUrl(uri, mode: LaunchMode.externalApplication));
    if (!opened) {
      controller.setNotice(
          'Google Maps could not be opened on this device.', NoticeType.error);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: <Widget>[
        TextButton.icon(
          style: TextButton.styleFrom(
              padding: EdgeInsets.zero,
              visualDensity: VisualDensity.compact,
              alignment: Alignment.centerLeft),
          onPressed: _open,
          icon: const Icon(Icons.map_outlined, size: 16),
          label: const Text('Open in Google Maps',
              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
        ),
        SelectableText(url,
            style: const TextStyle(
                color: ZenomColors.muted,
                fontSize: 10,
                fontFamily: 'monospace')),
      ],
    );
  }
}

class EmergencyLocationStatusPanel extends StatelessWidget {
  const EmergencyLocationStatusPanel(
      {super.key, required this.controller, required this.outcome});

  final ZenomController controller;
  final EmergencyLocationOutcome outcome;

  @override
  Widget build(BuildContext context) {
    final type = switch (outcome.state) {
      EmergencyLocationState.locating => NoticeType.info,
      EmergencyLocationState.shared => NoticeType.success,
      EmergencyLocationState.unavailable ||
      EmergencyLocationState.notAttached =>
        NoticeType.warning,
    };
    final fix = outcome.fix;
    final url = outcome.mapsUrl;
    return Column(
      key: const Key('emergency-location-status'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: <Widget>[
        Text('LOCATION',
            style: TextStyle(
                color: _color(type),
                fontSize: 10,
                fontWeight: FontWeight.w800,
                letterSpacing: 0.8)),
        const SizedBox(height: 4),
        Text(outcome.message,
            style: const TextStyle(
                color: ZenomColors.inkSecondary, fontSize: 11, height: 1.5)),
        if (fix != null) ...<Widget>[
          const SizedBox(height: 4),
          Text(fix.coordinatesLabel,
              style: const TextStyle(
                  color: ZenomColors.muted,
                  fontSize: 10,
                  fontFamily: 'monospace')),
        ],
        if (url != null) MapsLinkButton(controller: controller, url: url),
      ],
    );
  }

  Color _color(NoticeType type) => switch (type) {
        NoticeType.success => ZenomColors.accentDark,
        NoticeType.info => ZenomColors.muted,
        _ => const Color(0xFFA84E42),
      };
}

/// Confirmation dialog that previews the one-shot location before the
/// emergency is triggered. Pops with the preview future on confirm so the same
/// fix is reused, or null on cancel.
class EmergencyConfirmDialog extends StatefulWidget {
  const EmergencyConfirmDialog(
      {super.key, required this.controller, required this.alertCopy});

  final ZenomController controller;
  final String alertCopy;

  @override
  State<EmergencyConfirmDialog> createState() => _EmergencyConfirmDialogState();
}

class _EmergencyConfirmDialogState extends State<EmergencyConfirmDialog> {
  late final Future<LocationLookup> _preview;

  @override
  void initState() {
    super.initState();
    _preview = widget.controller
        .previewEmergencyLocation()
        .catchError((_) => const LocationLookup.failed(LocationFailure.error));
  }

  Widget _locationPreview() {
    return FutureBuilder<LocationLookup>(
      future: _preview,
      builder: (context, snapshot) {
        final lookup = snapshot.data;
        if (lookup == null) {
          return const Row(
            children: <Widget>[
              SizedBox(
                  width: 14,
                  height: 14,
                  child: CircularProgressIndicator(strokeWidth: 2)),
              SizedBox(width: 8),
              Expanded(
                child: Text('Finding your current location…',
                    style: TextStyle(color: ZenomColors.muted, fontSize: 11)),
              ),
            ],
          );
        }
        final fix = lookup.fix;
        if (fix == null) {
          final failure = lookup.failure ?? LocationFailure.error;
          return Column(
            key: const Key('emergency-location-preview-failed'),
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Text(
                  '${locationFailureReason(failure)} The emergency will continue without coordinates.',
                  style: const TextStyle(
                      color: Color(0xFFA84E42), fontSize: 11, height: 1.5)),
              if (failure == LocationFailure.consentOff ||
                  failure == LocationFailure.permissionDenied)
                const Padding(
                  padding: EdgeInsets.only(top: 4),
                  child: Text(
                      'To include location next time, turn on emergency location sharing in Settings → Security and allow location access for CaseSaathi.',
                      style: TextStyle(
                          color: ZenomColors.muted, fontSize: 10, height: 1.5)),
                ),
            ],
          );
        }
        final url = fix.mapsUrl;
        return Column(
          key: const Key('emergency-location-preview-found'),
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            Text(
                fix.stale
                    ? 'This recent (not live) location will be attached:'
                    : 'This location will be attached:',
                style: const TextStyle(
                    color: ZenomColors.inkSecondary, fontSize: 11)),
            const SizedBox(height: 2),
            Text(fix.coordinatesLabel,
                style: const TextStyle(
                    color: ZenomColors.muted,
                    fontSize: 10,
                    fontFamily: 'monospace')),
            if (url != null)
              MapsLinkButton(controller: widget.controller, url: url),
          ],
        );
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Trigger an emergency event?'),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            Text(
                'This device locks immediately. CaseSaathi will create one server-recorded event, attempt one location snapshot under your existing consent, and ${widget.alertCopy}. Emergency services are not contacted and location is not continuously tracked.'),
            const SizedBox(height: 14),
            _locationPreview(),
          ],
        ),
      ),
      actions: <Widget>[
        TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: const Text('Cancel')),
        ElevatedButton(
            onPressed: () => Navigator.of(context).pop(_preview),
            child: const Text('Confirm Emergency')),
      ],
    );
  }
}
