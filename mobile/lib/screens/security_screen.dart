import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../models.dart';
import '../session_controller.dart';
import '../theme.dart';
import '../widgets.dart';
import 'emergency_location_widgets.dart';
import 'trusted_circle_screen.dart';

class SecurityUnavailableScreen extends StatelessWidget {
  const SecurityUnavailableScreen({super.key, required this.controller});

  final ZenomController controller;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(22),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 560),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  const ZenomLogo(),
                  const SizedBox(height: 44),
                  const Eyebrow('PRIVATE WORKSPACE'),
                  Text('Security setup unavailable',
                      style: Theme.of(context)
                          .textTheme
                          .headlineMedium
                          ?.copyWith(
                              fontWeight: FontWeight.w600,
                              letterSpacing: -0.7)),
                  const SizedBox(height: 10),
                  const Text(
                      'Private records stay unavailable until the authenticated security service can be checked.',
                      style: TextStyle(
                          color: ZenomColors.muted, fontSize: 13, height: 1.6)),
                  const SizedBox(height: 18),
                  ZenomNotice(
                      message: controller.securityError ??
                          'Security setup could not be checked.',
                      type: NoticeType.error),
                  OutlinedButton(
                      onPressed: controller.refreshSecurity,
                      child: const Text('Try again')),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class SecuritySetupScreen extends StatefulWidget {
  const SecuritySetupScreen({super.key, required this.controller});

  final ZenomController controller;

  @override
  State<SecuritySetupScreen> createState() => _SecuritySetupScreenState();
}

class _SecuritySetupScreenState extends State<SecuritySetupScreen> {
  final _pinController = TextEditingController();
  final _confirmationController = TextEditingController();
  final _nameController = TextEditingController();
  final _relationshipController = TextEditingController();
  final _phoneController = TextEditingController();
  bool _locationConsent = false;
  String _invitationUrl = '';

  @override
  void dispose() {
    _pinController.dispose();
    _confirmationController.dispose();
    _nameController.dispose();
    _relationshipController.dispose();
    _phoneController.dispose();
    super.dispose();
  }

  Future<void> _setupPin() async {
    final pin = _pinController.text.trim();
    final confirmation = _confirmationController.text.trim();
    if (!RegExp(r'^\d{6}$').hasMatch(pin) ||
        !RegExp(r'^\d{6}$').hasMatch(confirmation)) {
      widget.controller.setNotice(
          'Use exactly six numeric digits for the PIN and confirmation.',
          NoticeType.warning);
      return;
    }
    if (pin != confirmation) {
      widget.controller
          .setNotice('PIN confirmation does not match.', NoticeType.warning);
      return;
    }
    final saved = await widget.controller.setupAppPin(
        pin: pin,
        confirmation: confirmation,
        locationConsent: _locationConsent);
    if (saved) {
      _pinController.clear();
      _confirmationController.clear();
    }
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
      phone: _phoneController.text,
    );
    final invitationUrl = stringValue(result?['invitationUrl']);
    if (invitationUrl.isNotEmpty) {
      _nameController.clear();
      _relationshipController.clear();
      _phoneController.clear();
      setState(() => _invitationUrl = invitationUrl);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: widget.controller,
      builder: (context, _) {
        final security = widget.controller.securityStatus;
        final pinConfigured = security?.pinConfigured == true;
        final contacts = security?.contacts ?? const <TrustedContact>[];
        return Scaffold(
          body: SafeArea(
            child: Center(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(22, 36, 22, 30),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 620),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      const ZenomLogo(),
                      const SizedBox(height: 42),
                      const Eyebrow('PRIVATE WORKSPACE / APP LOCK SETUP'),
                      Text('Configure your six-digit app PIN.',
                          style: Theme.of(context)
                              .textTheme
                              .headlineMedium
                              ?.copyWith(
                                  fontWeight: FontWeight.w600,
                                  letterSpacing: -0.8)),
                      const SizedBox(height: 10),
                      const Text(
                          'Create your six-digit app PIN to protect your private workspace. Trusted Circle contacts are optional and can be managed later in Settings → Security → Trusted Circle.',
                          style: TextStyle(
                              color: ZenomColors.muted,
                              fontSize: 13,
                              height: 1.6)),
                      const SizedBox(height: 20),
                      if (widget.controller.notice case final notice?)
                        ZenomNotice(message: notice.message, type: notice.type),
                      if (!pinConfigured)
                        ZenomPanel(
                          eyebrow: '01 / APP LOCK',
                          title: 'Create your six-digit PIN',
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: <Widget>[
                              const Text(
                                  'The PIN is independent from your Supabase magic-link session and is checked by a server-side salted verifier.',
                                  style: TextStyle(
                                      color: ZenomColors.muted,
                                      fontSize: 11,
                                      height: 1.5)),
                              const SizedBox(height: 17),
                              Row(children: <Widget>[
                                Expanded(
                                    child: FieldLabel(
                                        label: 'Six-digit PIN',
                                        child: TextField(
                                            controller: _pinController,
                                            obscureText: true,
                                            keyboardType: TextInputType.number,
                                            maxLength: 6,
                                            decoration: const InputDecoration(
                                                counterText: '')))),
                                const SizedBox(width: 12),
                                Expanded(
                                    child: FieldLabel(
                                        label: 'Confirm PIN',
                                        child: TextField(
                                            controller: _confirmationController,
                                            obscureText: true,
                                            keyboardType: TextInputType.number,
                                            maxLength: 6,
                                            decoration: const InputDecoration(
                                                counterText: ''))))
                              ]),
                              CheckboxListTile(
                                contentPadding: EdgeInsets.zero,
                                value: _locationConsent,
                                onChanged: (value) => setState(
                                    () => _locationConsent = value == true),
                                title: const Text(
                                    'Allow a one-time location snapshot if an app-lock emergency occurs.',
                                    style: TextStyle(
                                        fontSize: 12,
                                        fontWeight: FontWeight.w700)),
                                subtitle: const Text(
                                    'No continuous tracking is used. The operating-system permission prompt appears during this explicit setup action; an emergency never asks for new permission and is marked unavailable when no prior permission or fix exists.',
                                    style: TextStyle(
                                        color: ZenomColors.muted,
                                        fontSize: 10,
                                        height: 1.45)),
                              ),
                              const SizedBox(height: 8),
                              ElevatedButton(
                                  onPressed: widget.controller.securityBusy
                                      ? null
                                      : _setupPin,
                                  child: Text(widget.controller.securityBusy
                                      ? 'Saving…'
                                      : 'Save PIN and continue')),
                            ],
                          ),
                        )
                      else
                        ZenomPanel(
                          eyebrow: '02 / TRUSTED CIRCLE',
                          title: 'Invite at least one trusted contact',
                          trailing: IconButton(
                              onPressed: widget.controller.securityBusy
                                  ? null
                                  : widget.controller.refreshSecurity,
                              icon: const Icon(Icons.refresh, size: 19),
                              tooltip: 'Refresh'),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: <Widget>[
                              const Text(
                                  'Only contacts who accept the private invitation with their own authenticated CaseSaathi account can receive in-app emergency notifications. They never receive account or Evidence Vault access.',
                                  style: TextStyle(
                                      color: ZenomColors.muted,
                                      fontSize: 11,
                                      height: 1.5)),
                              const SizedBox(height: 17),
                              FieldLabel(
                                  label: 'Name',
                                  child:
                                      TextField(controller: _nameController)),
                              FieldLabel(
                                  label: 'Relationship (optional)',
                                  child: TextField(
                                      controller: _relationshipController)),
                              FieldLabel(
                                  label: 'Phone number',
                                  hint:
                                      'Use international format, for example +919876543210.',
                                  child: TextField(
                                      controller: _phoneController,
                                      keyboardType: TextInputType.phone)),
                              ElevatedButton(
                                  onPressed: widget.controller.securityBusy
                                      ? null
                                      : _invite,
                                  child: Text(widget.controller.securityBusy
                                      ? 'Creating…'
                                      : 'Create invitation')),
                              if (_invitationUrl.isNotEmpty) ...<Widget>[
                                const SizedBox(height: 10),
                                const Text('Private invitation link',
                                    style: TextStyle(
                                        fontSize: 12,
                                        fontWeight: FontWeight.w700)),
                                SelectableText(_invitationUrl,
                                    style: const TextStyle(
                                        color: ZenomColors.muted,
                                        fontSize: 10)),
                                const Text(
                                    'Share this link directly. It does not verify a phone number or grant workspace access.',
                                    style: TextStyle(
                                        color: ZenomColors.muted,
                                        fontSize: 10)),
                              ],
                              const SizedBox(height: 14),
                              ...contacts.map((contact) => Padding(
                                    padding: const EdgeInsets.only(top: 9),
                                    child: Row(
                                      children: <Widget>[
                                        Expanded(
                                            child: Column(
                                                crossAxisAlignment:
                                                    CrossAxisAlignment.start,
                                                children: <Widget>[
                                              Text(contact.name,
                                                  style: const TextStyle(
                                                      fontSize: 12,
                                                      fontWeight:
                                                          FontWeight.w700)),
                                              Text(
                                                  '${contact.relationship.isEmpty ? 'Trusted contact' : contact.relationship} · ${contact.phone} · ${contact.recipientLinked ? 'CaseSaathi account linked' : 'Waiting for account acceptance'}',
                                                  style: const TextStyle(
                                                      color: ZenomColors.muted,
                                                      fontSize: 10))
                                            ])),
                                        CapabilityBadge(
                                            contact.recipientLinked
                                                ? 'ready'
                                                : 'authorization_required',
                                            compact: true),
                                      ],
                                    ),
                                  )),
                              const SizedBox(height: 12),
                              Text(
                                  security?.trustedContactCount == 0
                                      ? 'Trusted Circle is optional. Without a linked contact, emergency alerts and recovery codes have no recipient; the app PIN still protects your records.'
                                      : 'Trusted Circle contacts are configured. The app will still ask for the PIN before opening private records.',
                                  style: const TextStyle(
                                      color: ZenomColors.muted,
                                      fontSize: 10,
                                      height: 1.5)),
                            ],
                          ),
                        ),
                      const SizedBox(height: 14),
                      IncomingTrustedRequestsPanel(
                          controller: widget.controller),
                    ],
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}

class AppLockScreen extends StatefulWidget {
  const AppLockScreen({super.key, required this.controller});

  final ZenomController controller;

  @override
  State<AppLockScreen> createState() => _AppLockScreenState();
}

class _AppLockScreenState extends State<AppLockScreen> {
  final _pinController = TextEditingController();
  final _recoveryController = TextEditingController();

  @override
  void dispose() {
    _pinController.dispose();
    _recoveryController.dispose();
    super.dispose();
  }

  Future<void> _unlock() async {
    if (!RegExp(r'^\d{6}$').hasMatch(_pinController.text.trim())) {
      widget.controller
          .setNotice('Enter exactly six numeric digits.', NoticeType.warning);
      return;
    }
    final success =
        await widget.controller.unlockWithPin(_pinController.text.trim());
    if (success) _pinController.clear();
  }

  Future<void> _redeem() async {
    final success = await widget.controller
        .redeemRecoveryCode(_recoveryController.text.trim());
    if (success) _recoveryController.clear();
  }

  Widget _recoveryPanel(RecoveryStatus recovery) {
    final controller = widget.controller;
    final canEnterCode =
        const <String>{'code_sent', 'invalid'}.contains(recovery.status);
    return ZenomPanel(
      eyebrow: 'EMERGENCY LOCKDOWN / RECOVERY',
      title: 'App remains locked.',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          const Text(
              'Lockdown protects the current app session. It does not contact emergency services or grant a Trusted Circle contact access to your records.',
              style: TextStyle(
                  color: ZenomColors.muted, fontSize: 11, height: 1.5)),
          const SizedBox(height: 10),
          ZenomNotice(
              message: recovery.message,
              type: recovery.status == 'code_sent'
                  ? NoticeType.info
                  : NoticeType.warning),
          if (recovery.errorCode != null)
            Text('Recovery status: ${recovery.errorCode}',
                style: const TextStyle(color: ZenomColors.muted, fontSize: 10)),
          if (canEnterCode) ...<Widget>[
            const SizedBox(height: 10),
            FieldLabel(
                label: 'Eight-digit recovery code',
                child: TextField(
                    controller: _recoveryController,
                    obscureText: true,
                    keyboardType: TextInputType.number,
                    maxLength: 8,
                    inputFormatters: <TextInputFormatter>[
                      FilteringTextInputFormatter.digitsOnly
                    ],
                    decoration: const InputDecoration(
                        counterText: '',
                        helperText:
                            'Single-use code received by the eligible Trusted Circle contact.',
                        helperMaxLines: 2))),
            ElevatedButton(
                onPressed: controller.securityBusy ? null : _redeem,
                child: Text(controller.securityBusy
                    ? 'Checking…'
                    : 'Recover this lock state')),
          ] else if (recovery.status != 'requesting')
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text(
                  recovery.status == 'no_eligible_recovery_contact'
                      ? 'No eligible recovery contact is configured. You can use the normal app PIN after the emergency lockout period.'
                      : 'The normal app PIN remains the safe fallback after the emergency lockout period. Delivery failures do not unlock the app automatically.',
                  style: const TextStyle(
                      color: ZenomColors.muted, fontSize: 10, height: 1.5)),
            ),
          if (recovery.retryable)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: OutlinedButton(
                  onPressed: controller.securityBusy
                      ? null
                      : controller.retryRecoveryDelivery,
                  child: Text(controller.securityBusy
                      ? 'Requesting…'
                      : 'Try recovery delivery again')),
            ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: widget.controller,
      builder: (context, _) {
        final controller = widget.controller;
        final notice = controller.notice;
        final recovery = controller.emergencyRecovery;
        return Scaffold(
          body: SafeArea(
            child: Center(
              child: SingleChildScrollView(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 430),
                  child: Padding(
                    padding: const EdgeInsets.all(22),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                        const ZenomLogo(),
                        const SizedBox(height: 38),
                        if (notice != null)
                          ZenomNotice(
                              message: notice.message, type: notice.type),
                        if (recovery != null) ...<Widget>[
                          _recoveryPanel(recovery),
                          const SizedBox(height: 14),
                        ],
                        if (controller.emergencyLocation != null) ...<Widget>[
                          ZenomPanel(
                            child: EmergencyLocationStatusPanel(
                                controller: controller,
                                outcome: controller.emergencyLocation!),
                          ),
                          const SizedBox(height: 14),
                        ],
                        ZenomPanel(
                          title: recovery == null
                              ? 'App is locked.'
                              : 'Unlock with your app PIN',
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: <Widget>[
                              FieldLabel(
                                  label: 'Six-digit PIN',
                                  child: TextField(
                                      controller: _pinController,
                                      obscureText: true,
                                      keyboardType: TextInputType.number,
                                      maxLength: 6,
                                      autofocus: recovery == null,
                                      inputFormatters: <TextInputFormatter>[
                                        FilteringTextInputFormatter.digitsOnly
                                      ],
                                      decoration: const InputDecoration(
                                          counterText: ''))),
                              if (controller.securityError != null)
                                ZenomNotice(
                                    message: controller.securityError!,
                                    type: NoticeType.error),
                              ElevatedButton(
                                  onPressed: controller.securityBusy ||
                                          controller.emergencyInFlight
                                      ? null
                                      : _unlock,
                                  child: Text(controller.securityBusy
                                      ? 'Checking…'
                                      : 'Unlock')),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}
