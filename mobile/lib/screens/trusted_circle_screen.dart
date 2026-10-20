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
  final _messageController = TextEditingController();
  final Set<String> _selectedContacts = <String>{};
  bool _confirmed = false;

  @override
  void dispose() {
    _nameController.dispose();
    _relationshipController.dispose();
    _phoneController.dispose();
    _messageController.dispose();
    super.dispose();
  }

  Future<void> _invite() async {
    if (_nameController.text.trim().isEmpty || _phoneController.text.trim().isEmpty) {
      widget.controller.setNotice('Enter a name and an international phone number.', NoticeType.warning);
      return;
    }
    final result = await widget.controller.inviteTrustedContact(name: _nameController.text, relationship: _relationshipController.text, phone: _phoneController.text);
    if (stringValue(mapValue(result?['delivery'])['status']) == 'sent') {
      _nameController.clear();
      _relationshipController.clear();
      _phoneController.clear();
    }
  }

  Future<void> _revoke(TrustedContact contact) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Revoke trusted contact?'),
        content: Text('${contact.name} will no longer be eligible for emergency alerts.'),
        actions: <Widget>[
          TextButton(onPressed: () => Navigator.of(context).pop(false), child: const Text('Cancel')),
          ElevatedButton(onPressed: () => Navigator.of(context).pop(true), child: const Text('Revoke')),
        ],
      ),
    );
    if (confirmed == true) await widget.controller.revokeTrustedContact(contact.id);
  }

  Future<void> _support() async {
    final ids = _selectedContacts.isEmpty ? <String>[] : _selectedContacts.toList();
    await widget.controller.askTrustedCircleSupport(message: _messageController.text, contactIds: ids, confirmed: _confirmed);
    if (widget.controller.notice?.type == NoticeType.success) {
      _messageController.clear();
      setState(() => _confirmed = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: widget.controller,
      builder: (context, _) {
        final contacts = widget.controller.securityStatus?.contacts ?? const <TrustedContact>[];
        final eligible = contacts.where((contact) => contact.status == 'accepted' && contact.phoneVerified).toList();
        return ListView(
          padding: const EdgeInsets.fromLTRB(16, 18, 16, 28),
          children: <Widget>[
            const Eyebrow('PRIVATE WORKSPACE / SAFETY'),
            Text('Trusted Circle', style: Theme.of(context).textTheme.headlineMedium?.copyWith(fontWeight: FontWeight.w600, letterSpacing: -0.7)),
            const SizedBox(height: 8),
            const Text('Choose who can receive a narrow emergency check-in. Contacts never receive account, case, incident, timeline, or Evidence Vault access.', style: TextStyle(color: ZenomColors.muted, fontSize: 12, height: 1.55)),
            const SizedBox(height: 16),
            ZenomPanel(
              eyebrow: 'CONTACTS',
              title: 'Accepted contacts',
              trailing: IconButton(onPressed: widget.controller.securityBusy ? null : widget.controller.refreshSecurity, icon: const Icon(Icons.refresh, size: 19), tooltip: 'Refresh'),
              child: contacts.isEmpty
                  ? const Text('No trusted contacts have been invited.', style: TextStyle(color: ZenomColors.muted, fontSize: 11))
                  : Column(children: contacts.map((contact) => Padding(padding: const EdgeInsets.only(bottom: 12), child: Row(children: <Widget>[Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: <Widget>[Text(contact.name, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700)), Text('${contact.relationship.isEmpty ? 'Trusted contact' : contact.relationship} · ${contact.phone}', style: const TextStyle(color: ZenomColors.muted, fontSize: 10))])), CapabilityBadge(contact.status == 'accepted' && contact.phoneVerified ? 'ready' : contact.status == 'revoked' ? 'disabled' : 'authorization_required', compact: true), if (contact.status != 'revoked') IconButton(onPressed: widget.controller.securityBusy ? null : () => _revoke(contact), icon: const Icon(Icons.remove_circle_outline, size: 18), tooltip: 'Revoke')]))).toList()),
            ),
            const SizedBox(height: 14),
            ZenomPanel(
              eyebrow: 'INVITATION',
              title: 'Add a trusted contact',
              child: Column(children: <Widget>[
                const Align(alignment: Alignment.centerLeft, child: Text('The server sends a one-time invitation and verification code through the configured SMS provider.', style: TextStyle(color: ZenomColors.muted, fontSize: 11, height: 1.5))),
                const SizedBox(height: 14),
                FieldLabel(label: 'Name', child: TextField(controller: _nameController)),
                FieldLabel(label: 'Relationship (optional)', child: TextField(controller: _relationshipController)),
                FieldLabel(label: 'Phone number', hint: 'Use international format, for example +919876543210.', child: TextField(controller: _phoneController, keyboardType: TextInputType.phone)),
                Align(alignment: Alignment.centerLeft, child: ElevatedButton(onPressed: widget.controller.securityBusy ? null : _invite, child: Text(widget.controller.securityBusy ? 'Sending…' : 'Send invitation'))),
              ]),
            ),
            const SizedBox(height: 14),
            ZenomPanel(
              eyebrow: 'ASK FOR SUPPORT',
              title: 'Send an explicit check-in request',
              child: eligible.isEmpty
                  ? const Text('No accepted, phone-verified contacts are available yet.', style: TextStyle(color: ZenomColors.muted, fontSize: 11))
                  : Column(children: <Widget>[
                      const Align(alignment: Alignment.centerLeft, child: Text('This is not an emergency alert. It sends only the message you write, with no evidence or location included.', style: TextStyle(color: ZenomColors.muted, fontSize: 11, height: 1.5))),
                      const SizedBox(height: 13),
                      FieldLabel(label: 'Message', child: TextField(controller: _messageController, onChanged: (_) => setState(() {}), maxLength: 1000, maxLines: 4, decoration: const InputDecoration(hintText: 'Could you check in with me when you can?'))),
                      const Align(alignment: Alignment.centerLeft, child: Text('Recipients', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700))),
                      ...eligible.map((contact) => CheckboxListTile(contentPadding: EdgeInsets.zero, value: _selectedContacts.isEmpty || _selectedContacts.contains(contact.id), onChanged: (value) => setState(() { if (_selectedContacts.isEmpty) { _selectedContacts.addAll(eligible.map((item) => item.id)); } if (value == true) { _selectedContacts.add(contact.id); } else { _selectedContacts.remove(contact.id); } }), title: Text('${contact.name} · ${contact.phone}', style: const TextStyle(fontSize: 11)), controlAffinity: ListTileControlAffinity.leading)),
                      CheckboxListTile(contentPadding: EdgeInsets.zero, value: _confirmed, onChanged: (value) => setState(() => _confirmed = value == true), title: const Text('I confirm this request is intentional.', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700)), subtitle: const Text('Only accepted, phone-verified contacts selected above will receive it.', style: TextStyle(color: ZenomColors.muted, fontSize: 10)), controlAffinity: ListTileControlAffinity.leading),
                      Align(alignment: Alignment.centerLeft, child: ElevatedButton(onPressed: widget.controller.securityBusy || _messageController.text.trim().isEmpty || !_confirmed ? null : _support, child: Text(widget.controller.securityBusy ? 'Sending…' : 'Send support request'))),
                    ]),
            ),
            const SizedBox(height: 14),
            ZenomPanel(
              eyebrow: 'LOCATION CONSENT',
              title: 'One-time emergency location',
              child: SwitchListTile(
                contentPadding: EdgeInsets.zero,
                value: widget.controller.securityStatus?.locationConsent == true,
                onChanged: widget.controller.securityBusy ? null : widget.controller.setLocationConsent,
                title: const Text('Allow a location request at emergency time', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
                subtitle: const Text('This never enables continuous tracking. The mobile client marks location unavailable when a supported fix is not available.', style: TextStyle(color: ZenomColors.muted, fontSize: 10, height: 1.45)),
              ),
            ),
          ],
        );
      },
    );
  }
}
