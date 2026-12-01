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
  final _emailController = TextEditingController();
  final _relationshipController = TextEditingController();
  final _phoneController = TextEditingController();
  String _invitationUrl = '';

  @override
  void dispose() {
    _nameController.dispose();
    _emailController.dispose();
    _relationshipController.dispose();
    _phoneController.dispose();
    super.dispose();
  }

  Future<void> _invite() async {
    if (_nameController.text.trim().isEmpty ||
        (_emailController.text.trim().isEmpty &&
            _phoneController.text.trim().isEmpty)) {
      widget.controller.setNotice(
          'Enter a display name and an email address (or an international phone number to check for a discoverable account).',
          NoticeType.warning);
      return;
    }
    final result = await widget.controller.inviteTrustedContact(
        name: _nameController.text,
        email: _emailController.text,
        relationship: _relationshipController.text,
        phone: _phoneController.text);
    if (result == null) return;
    final status = stringValue(result['status']);
    if (status == 'email_fallback_required') return;
    final invitationUrl = stringValue(result['invitationUrl']);
    _nameController.clear();
    _emailController.clear();
    _relationshipController.clear();
    _phoneController.clear();
    setState(() => _invitationUrl = invitationUrl);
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

  String _contactStatusText(TrustedContact contact) {
    if (contact.status == 'revoked' || contact.state == 'revoked') {
      return 'Revoked';
    }
    if (contact.recipientLinked || contact.state == 'linked') return 'Linked';
    if (contact.state == 'pending_request' || contact.recipientMatched) {
      return 'Pending in-app request';
    }
    if ((contact.email ?? '').isNotEmpty) return 'Invitation pending (email)';
    return 'Pending — no CaseSaathi account linked';
  }

  String _phoneStatusText(TrustedContact contact) {
    if (contact.phone.isEmpty) return 'No phone stored';
    return contact.phoneVerified
        ? '${contact.phone} (verified)'
        : '${contact.phone} (unverified)';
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
            const Eyebrow('SETTINGS / SECURITY'),
            Text('Trusted Circle (Optional)',
                style: Theme.of(context).textTheme.headlineMedium?.copyWith(
                    fontWeight: FontWeight.w600, letterSpacing: -0.7)),
            const SizedBox(height: 8),
            const Text(
                'Trusted Circle is optional. When configured, linked CaseSaathi accounts receive event-specific in-app emergency notifications without any access to your account, cases, incidents, timeline, or Evidence Vault.',
                style: TextStyle(
                    color: ZenomColors.muted, fontSize: 12, height: 1.55)),
            const SizedBox(height: 16),
            IncomingTrustedRequestsPanel(controller: widget.controller),
            ZenomPanel(
              eyebrow: 'CONTACTS',
              title: 'Trusted Circle contacts',
              trailing: IconButton(
                  onPressed: widget.controller.securityBusy
                      ? null
                      : widget.controller.refreshSecurity,
                  icon: const Icon(Icons.refresh, size: 19),
                  tooltip: 'Refresh'),
              child: contacts.isEmpty
                  ? const Text(
                      'No trusted contacts added yet. Your workspace works normally without Trusted Circle contacts.',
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
                                          '${contact.relationship.isEmpty ? 'Trusted contact' : contact.relationship}${contact.email != null ? ' · ${contact.email}' : ''} · ${_phoneStatusText(contact)} · ${_contactStatusText(contact)}',
                                          style: const TextStyle(
                                              color: ZenomColors.muted,
                                              fontSize: 10))
                                    ])),
                                CapabilityBadge(
                                    contact.recipientLinked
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
              eyebrow: 'ADD CONTACT',
              title: 'Add a Trusted Circle contact',
              child: Column(children: <Widget>[
                const Align(
                    alignment: Alignment.centerLeft,
                    child: Text(
                        'Existing discoverable CaseSaathi accounts receive a pending in-app request. Unregistered emails receive an invitation email when server email delivery is configured.',
                        style: TextStyle(
                            color: ZenomColors.muted,
                            fontSize: 11,
                            height: 1.5))),
                const SizedBox(height: 14),
                FieldLabel(
                    label: 'Display name',
                    child: TextField(controller: _nameController)),
                FieldLabel(
                    label: 'Email address',
                    hint: 'Primary identity and invitation channel.',
                    child: TextField(
                        controller: _emailController,
                        keyboardType: TextInputType.emailAddress)),
                FieldLabel(
                    label: 'Phone number (optional, saved as unverified)',
                    hint:
                        'International format (e.g. +919876543210). Stored as unverified contact info; no OTP or SMS is sent.',
                    child: TextField(
                        controller: _phoneController,
                        keyboardType: TextInputType.phone)),
                FieldLabel(
                    label: 'Relationship (optional)',
                    child: TextField(controller: _relationshipController)),
                Align(
                    alignment: Alignment.centerLeft,
                    child: ElevatedButton(
                        onPressed:
                            widget.controller.securityBusy ? null : _invite,
                        child: Text(widget.controller.securityBusy
                            ? 'Saving…'
                            : 'Send request or invitation'))),
                if (_invitationUrl.isNotEmpty) ...<Widget>[
                  const SizedBox(height: 12),
                  const Align(
                      alignment: Alignment.centerLeft,
                      child: Text('Expiring invitation link',
                          style: TextStyle(
                              fontSize: 12, fontWeight: FontWeight.w700))),
                  SelectableText(_invitationUrl,
                      style: const TextStyle(
                          color: ZenomColors.muted, fontSize: 10)),
                  const Text(
                      'Only the invited email address can accept this link. It does not verify a phone number or grant workspace access.',
                      style: TextStyle(color: ZenomColors.muted, fontSize: 10)),
                ],
              ]),
            ),
            const SizedBox(height: 14),
            const ZenomPanel(
              eyebrow: 'IN-APP DELIVERY',
              title: 'Emergency alerts stay inside CaseSaathi',
              child: Text(
                  'No SMS, WhatsApp, or push delivery is attempted. Linked recipients authenticate in CaseSaathi and review event-specific alerts in their private inbox.',
                  style: TextStyle(
                      color: ZenomColors.muted, fontSize: 11, height: 1.5)),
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

class IncomingTrustedRequestsPanel extends StatelessWidget {
  const IncomingTrustedRequestsPanel({super.key, required this.controller});

  final ZenomController controller;

  @override
  Widget build(BuildContext context) {
    final requests = controller.securityStatus?.incomingRequests ??
        const <IncomingTrustedRequest>[];
    if (requests.isEmpty) return const SizedBox.shrink();
    final busy = controller.securityBusy;
    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: ZenomPanel(
        eyebrow: 'INCOMING REQUESTS',
        title: 'Trusted Circle requests for your account',
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            const Text(
                'Explicitly accept a request while signed in to your own CaseSaathi account to receive event-specific in-app emergency notifications. Accepting never exposes your private workspace.',
                style: TextStyle(
                    color: ZenomColors.muted, fontSize: 11, height: 1.5)),
            for (final request in requests)
              Padding(
                padding: const EdgeInsets.only(top: 12),
                child: Row(
                  children: <Widget>[
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: <Widget>[
                          Text(request.name,
                              style: const TextStyle(
                                  fontSize: 12, fontWeight: FontWeight.w700)),
                          Text(
                              '${request.relationship.isEmpty ? 'Trusted Circle request' : request.relationship} · ${request.recipientLinked ? 'Active and linked to your account' : 'Awaiting your explicit acceptance'}',
                              style: const TextStyle(
                                  color: ZenomColors.muted, fontSize: 10)),
                        ],
                      ),
                    ),
                    if (!request.recipientLinked)
                      TextButton(
                          onPressed: busy
                              ? null
                              : () => controller.respondToTrustedRequest(
                                  request.id,
                                  accept: true),
                          child: const Text('Accept')),
                    TextButton(
                        onPressed: busy
                            ? null
                            : () => controller.respondToTrustedRequest(
                                request.id,
                                accept: false),
                        child: Text(
                            request.recipientLinked ? 'Leave' : 'Decline')),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}
