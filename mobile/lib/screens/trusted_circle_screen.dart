import 'package:flutter/material.dart';

import '../models.dart';
import '../session_controller.dart';
import '../theme.dart';
import '../widgets.dart';

class TrustedCircleScreen extends StatefulWidget {
  const TrustedCircleScreen({super.key, required this.controller});

  final ZenomController controller;

  @override
  State<TrustedCircleScreen> createState() => _TrustedCircleScreenState();
}

class _TrustedCircleScreenState extends State<TrustedCircleScreen> {
  final _nameController = TextEditingController();
  final _relationshipController = TextEditingController();
  final _phoneController = TextEditingController();
  String _invitationUrl = '';

  @override
  void dispose() {
    _nameController.dispose();
    _relationshipController.dispose();
    _phoneController.dispose();
    super.dispose();
  }

  Future<void> _invite() async {
    if (_nameController.text.trim().isEmpty ||
        _phoneController.text.trim().isEmpty) {
      widget.controller.setNotice(
          'Enter a name and an international phone number.',
          NoticeType.warning);
      return;
    }
    final result = await widget.controller.inviteTrustedContact(
        name: _nameController.text,
        relationship: _relationshipController.text,
        phone: _phoneController.text);
    final invitationUrl = stringValue(result?['invitationUrl']);
    if (invitationUrl.isNotEmpty) {
      _nameController.clear();
      _relationshipController.clear();
      _phoneController.clear();
      setState(() => _invitationUrl = invitationUrl);
    }
  }

  Future<void> _revoke(TrustedContact contact) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Revoke trusted contact?'),
        content: Text(
            '${contact.name} will no longer be eligible for emergency alerts.'),
        actions: <Widget>[
          TextButton(
              onPressed: () => Navigator.of(context).pop(false),
              child: const Text('Cancel')),
          ElevatedButton(
              onPressed: () => Navigator.of(context).pop(true),
              child: const Text('Revoke')),
        ],
      ),
    );
    if (confirmed == true) {
      await widget.controller.revokeTrustedContact(contact.id);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: widget.controller,
      builder: (context, _) {
        final contacts = widget.controller.securityStatus?.contacts ??
            const <TrustedContact>[];
        return ListView(
          padding: const EdgeInsets.fromLTRB(16, 18, 16, 28),
          children: <Widget>[
            const Eyebrow('PRIVATE WORKSPACE / SAFETY'),
            Text('Trusted Circle',
                style: Theme.of(context).textTheme.headlineMedium?.copyWith(
                    fontWeight: FontWeight.w600, letterSpacing: -0.7)),
            const SizedBox(height: 8),
            const Text(
                'Choose who can receive a narrow emergency check-in. Contacts never receive account, case, incident, timeline, or Evidence Vault access.',
                style: TextStyle(
                    color: ZenomColors.muted, fontSize: 12, height: 1.55)),
            const SizedBox(height: 16),
            ZenomPanel(
              eyebrow: 'CONTACTS',
              title: 'Accepted contacts',
              trailing: IconButton(
                  onPressed: widget.controller.securityBusy
                      ? null
                      : widget.controller.refreshSecurity,
                  icon: const Icon(Icons.refresh, size: 19),
                  tooltip: 'Refresh'),
              child: contacts.isEmpty
                  ? const Text('No trusted contacts have been invited.',
                      style: TextStyle(color: ZenomColors.muted, fontSize: 11))
                  : Column(
                      children: contacts
                          .map((contact) => Padding(
                              padding: const EdgeInsets.only(bottom: 12),
                              child: Row(children: <Widget>[
                                Expanded(
                                    child: Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.start,
                                        children: <Widget>[
                                      Text(contact.name,
                                          style: const TextStyle(
                                              fontSize: 12,
                                              fontWeight: FontWeight.w700)),
                                      Text(
                                          '${contact.relationship.isEmpty ? 'Trusted contact' : contact.relationship} · ${contact.phone}',
                                          style: const TextStyle(
                                              color: ZenomColors.muted,
                                              fontSize: 10))
                                    ])),
                                CapabilityBadge(
                                    contact.status == 'accepted' &&
                                            contact.phoneVerified
                                        ? 'ready'
                                        : contact.status == 'revoked'
                                            ? 'disabled'
                                            : 'authorization_required',
                                    compact: true),
                                if (contact.status != 'revoked')
                                  IconButton(
                                      onPressed: widget.controller.securityBusy
                                          ? null
                                          : () => _revoke(contact),
                                      icon: const Icon(
                                          Icons.remove_circle_outline,
                                          size: 18),
                                      tooltip: 'Revoke')
                              ])))
                          .toList()),
            ),
            const SizedBox(height: 14),
            ZenomPanel(
              eyebrow: 'INVITATION',
              title: 'Add a trusted contact',
              child: Column(children: <Widget>[
                const Align(
                    alignment: Alignment.centerLeft,
                    child: Text(
                         'Create a private invitation link and ask the contact to authenticate their own Zenom account. No external message is sent.',
                        style: TextStyle(
                            color: ZenomColors.muted,
                            fontSize: 11,
                            height: 1.5))),
                const SizedBox(height: 14),
                FieldLabel(
                    label: 'Name',
                    child: TextField(controller: _nameController)),
                FieldLabel(
                    label: 'Relationship (optional)',
                    child: TextField(controller: _relationshipController)),
                FieldLabel(
                    label: 'Phone number',
                    hint:
                        'Use international format, for example +919876543210.',
                    child: TextField(
                        controller: _phoneController,
                        keyboardType: TextInputType.phone)),
                Align(
                    alignment: Alignment.centerLeft,
                    child: ElevatedButton(
                        onPressed:
                            widget.controller.securityBusy ? null : _invite,
                        child: Text(widget.controller.securityBusy
                             ? 'Creating…'
                             : 'Create invitation'))),
                if (_invitationUrl.isNotEmpty) ...<Widget>[
                  const SizedBox(height: 12),
                  const Align(alignment: Alignment.centerLeft, child: Text('Private invitation link', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700))),
                  SelectableText(_invitationUrl, style: const TextStyle(color: ZenomColors.muted, fontSize: 10)),
                  const Text('Share this link directly. It does not verify a phone number or grant workspace access.', style: TextStyle(color: ZenomColors.muted, fontSize: 10)),
                ],
              ]),
            ),
            const SizedBox(height: 14),
             const ZenomPanel(
               eyebrow: 'IN-APP DELIVERY',
               title: 'Emergency alerts stay inside Zenom',
               child: Text(
                   'No SMS, WhatsApp, email, or push delivery is attempted. Linked recipients authenticate in Zenom and review event-specific alerts in their private inbox.',
                   style: TextStyle(color: ZenomColors.muted, fontSize: 11, height: 1.5)),
             ),
            const SizedBox(height: 14),
            ZenomPanel(
              eyebrow: 'LOCATION CONSENT',
              title: 'One-time emergency location',
              child: SwitchListTile(
                contentPadding: EdgeInsets.zero,
                value:
                    widget.controller.securityStatus?.locationConsent == true,
                onChanged: widget.controller.securityBusy
                    ? null
                    : widget.controller.setLocationConsent,
                title: const Text('Allow a one-time location snapshot',
                    style:
                        TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
                subtitle: const Text(
                    'The operating-system permission prompt appears during this explicit consent action. An emergency never asks for new permission; no continuous tracking is enabled.',
                    style: TextStyle(
                        color: ZenomColors.muted, fontSize: 10, height: 1.45)),
              ),
            ),
          ],
        );
      },
    );
  }
}
