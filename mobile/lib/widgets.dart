import 'package:flutter/material.dart';

import 'models.dart';
import 'theme.dart';

class ZenomLogo extends StatelessWidget {
  const ZenomLogo({super.key, this.compact = false});

  final bool compact;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: <Widget>[
        SizedBox(
          width: compact ? 24 : 28,
          height: compact ? 25 : 29,
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            crossAxisAlignment: CrossAxisAlignment.center,
            children: <Widget>[
              _logoBar(13, 0.62),
              const SizedBox(width: 2),
              _logoBar(23, 1),
              const SizedBox(width: 2),
              _logoBar(17, 0.8),
            ],
          ),
        ),
        const SizedBox(width: 8),
        Text(
          'CaseSaathi',
          style: TextStyle(
            color: ZenomColors.ink,
            fontSize: compact ? 22 : 24,
            fontWeight: FontWeight.w700,
            letterSpacing: -1.3,
          ),
        ),
      ],
    );
  }

  Widget _logoBar(double height, double opacity) {
    return Opacity(
      opacity: opacity,
      child: Container(
        width: 5,
        height: height,
        decoration: BoxDecoration(
          color: ZenomColors.accent,
          borderRadius: BorderRadius.circular(5),
        ),
      ),
    );
  }
}

class ZenomPanel extends StatelessWidget {
  const ZenomPanel(
      {super.key,
      this.eyebrow,
      this.title,
      this.trailing,
      required this.child,
      this.padding = const EdgeInsets.all(18)});

  final String? eyebrow;
  final String? title;
  final Widget? trailing;
  final Widget child;
  final EdgeInsetsGeometry padding;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Padding(
        padding: padding,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            if (eyebrow != null || title != null || trailing != null)
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                        if (eyebrow != null) Eyebrow(eyebrow!),
                        if (title != null)
                          Text(
                            title!,
                            style: Theme.of(context)
                                .textTheme
                                .titleMedium
                                ?.copyWith(
                                  fontWeight: FontWeight.w700,
                                  letterSpacing: -0.3,
                                ),
                          ),
                      ],
                    ),
                  ),
                  if (trailing != null) ...<Widget>[
                    const SizedBox(width: 10),
                    trailing!
                  ],
                ],
              ),
            if (eyebrow != null || title != null || trailing != null)
              const SizedBox(height: 14),
            child,
          ],
        ),
      ),
    );
  }
}

class Eyebrow extends StatelessWidget {
  const Eyebrow(this.text, {super.key, this.color = ZenomColors.accent});

  final String text;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 7),
      child: Text(
        text,
        style: TextStyle(
          color: color,
          fontSize: 10,
          fontWeight: FontWeight.w800,
          letterSpacing: 1.1,
        ),
      ),
    );
  }
}

class ZenomNotice extends StatelessWidget {
  const ZenomNotice(
      {super.key,
      required this.message,
      this.type = NoticeType.info,
      this.icon});

  final String message;
  final NoticeType type;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final (background, border, foreground, defaultIcon) = switch (type) {
      NoticeType.success => (
          const Color(0xFFEDF4ED),
          const Color(0xFFD9E8DA),
          ZenomColors.green,
          Icons.check_circle_outline
        ),
      NoticeType.warning => (
          ZenomColors.amberSoft,
          const Color(0xFFE8E0C8),
          ZenomColors.amber,
          Icons.warning_amber_outlined
        ),
      NoticeType.error => (
          ZenomColors.redSoft,
          const Color(0xFFEFD8D4),
          ZenomColors.red,
          Icons.error_outline
        ),
      NoticeType.info => (
          const Color(0xFFF2F6F0),
          const Color(0xFFDDE7DC),
          const Color(0xFF5F7165),
          Icons.info_outline
        ),
    };
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: 14),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
      decoration: BoxDecoration(
        color: background,
        border: Border.all(color: border),
        borderRadius: BorderRadius.circular(8),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Icon(icon ?? defaultIcon, color: foreground, size: 17),
          const SizedBox(width: 9),
          Expanded(
            child: Text(
              message,
              style: TextStyle(color: foreground, fontSize: 12, height: 1.45),
            ),
          ),
        ],
      ),
    );
  }
}

enum NoticeType { info, success, warning, error }

class LoadingState extends StatelessWidget {
  const LoadingState({super.key, this.message = 'Loading…'});

  final String message;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 17),
      decoration: BoxDecoration(
        border: Border.all(color: ZenomColors.lineStrong),
        borderRadius: BorderRadius.circular(8),
      ),
      child: Row(
        children: <Widget>[
          const SizedBox(
              width: 18,
              height: 18,
              child: CircularProgressIndicator(strokeWidth: 2)),
          const SizedBox(width: 11),
          Expanded(
              child: Text(message,
                  style:
                      const TextStyle(color: ZenomColors.muted, fontSize: 12))),
        ],
      ),
    );
  }
}

class EmptyState extends StatelessWidget {
  const EmptyState({super.key, required this.title, this.message, this.action});

  final String title;
  final String? message;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 27),
      child: Column(
        children: <Widget>[
          Container(
            width: 45,
            height: 45,
            decoration: BoxDecoration(
                color: ZenomColors.surfaceSoft,
                borderRadius: BorderRadius.circular(13)),
            child: const Icon(Icons.folder_open_outlined,
                color: ZenomColors.accent),
          ),
          const SizedBox(height: 12),
          Text(title,
              textAlign: TextAlign.center,
              style:
                  const TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
          if (message != null) ...<Widget>[
            const SizedBox(height: 6),
            Text(message!,
                textAlign: TextAlign.center,
                style: const TextStyle(
                    color: ZenomColors.muted, fontSize: 11, height: 1.5)),
          ],
          if (action != null) ...<Widget>[const SizedBox(height: 14), action!],
        ],
      ),
    );
  }
}

class ErrorState extends StatelessWidget {
  const ErrorState({super.key, required this.message, this.onRetry});

  final String message;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: <Widget>[
        Text(message,
            style: const TextStyle(
                color: ZenomColors.red, fontSize: 12, height: 1.5)),
        if (onRetry != null) ...<Widget>[
          const SizedBox(height: 10),
          OutlinedButton(onPressed: onRetry, child: const Text('Try again'))
        ],
      ],
    );
  }
}

class FieldLabel extends StatelessWidget {
  const FieldLabel(
      {super.key, required this.label, required this.child, this.hint});

  final String label;
  final Widget child;
  final String? hint;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Text(label,
              style: const TextStyle(
                  color: ZenomColors.inkSecondary,
                  fontSize: 12,
                  fontWeight: FontWeight.w700)),
          const SizedBox(height: 6),
          child,
          if (hint != null) ...<Widget>[
            const SizedBox(height: 5),
            Text(hint!,
                style: const TextStyle(
                    color: ZenomColors.muted, fontSize: 10, height: 1.4))
          ],
        ],
      ),
    );
  }
}

class CaseContextBar extends StatelessWidget {
  const CaseContextBar(
      {super.key,
      required this.cases,
      required this.selectedCase,
      required this.onChanged,
      this.onCreateCase});

  final List<CaseRecord> cases;
  final CaseRecord? selectedCase;
  final ValueChanged<String?> onChanged;
  final VoidCallback? onCreateCase;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: 14),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: const Color(0xFFFBFCF9),
        border: Border.all(color: const Color(0xFFE2E8DF)),
        borderRadius: BorderRadius.circular(9),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          const Eyebrow('ACTIVE CASE'),
          Text(selectedCase?.title ?? 'No case selected',
              style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13),
              maxLines: 1,
              overflow: TextOverflow.ellipsis),
          const SizedBox(height: 3),
          Text(
            selectedCase == null
                ? 'Create a case from Dashboard to begin.'
                : 'All edits and uploads are tied to this authenticated case record.',
            style: const TextStyle(
                color: ZenomColors.muted, fontSize: 10, height: 1.4),
          ),
          const SizedBox(height: 11),
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: <Widget>[
              Expanded(
                child: DropdownButtonFormField<String>(
                  initialValue: selectedCase?.id,
                  isExpanded: true,
                  decoration:
                      const InputDecoration(labelText: 'Case', isDense: true),
                  hint: Text(cases.isEmpty ? 'No cases yet' : 'Select a case'),
                  items: cases
                      .map((item) => DropdownMenuItem<String>(
                          value: item.id,
                          child: Text(item.title,
                              overflow: TextOverflow.ellipsis)))
                      .toList(),
                  onChanged: cases.isEmpty ? null : onChanged,
                ),
              ),
              if (selectedCase == null && onCreateCase != null) ...<Widget>[
                const SizedBox(width: 9),
                OutlinedButton(
                    onPressed: onCreateCase, child: const Text('Create'))
              ],
            ],
          ),
        ],
      ),
    );
  }
}

class StatusBadge extends StatelessWidget {
  const StatusBadge(this.status, {super.key, this.compact = false});

  final String status;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final copy = storageStatusCopy(status);
    final color = switch (copy.tone) {
      StatusTone.ready => ZenomColors.green,
      StatusTone.error => ZenomColors.red,
      StatusTone.pending => ZenomColors.amber,
      StatusTone.muted => ZenomColors.muted,
    };
    final background = switch (copy.tone) {
      StatusTone.ready => const Color(0xFFEDF4ED),
      StatusTone.error => ZenomColors.redSoft,
      StatusTone.pending => ZenomColors.amberSoft,
      StatusTone.muted => ZenomColors.surfaceSoft,
    };
    return Container(
      padding: EdgeInsets.symmetric(
          horizontal: compact ? 6 : 8, vertical: compact ? 3 : 5),
      decoration: BoxDecoration(
          color: background, borderRadius: BorderRadius.circular(5)),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          Container(
              width: 5,
              height: 5,
              decoration: BoxDecoration(color: color, shape: BoxShape.circle)),
          const SizedBox(width: 5),
          Text(copy.label,
              style: TextStyle(
                  color: color,
                  fontSize: compact ? 9 : 10,
                  fontWeight: FontWeight.w700)),
        ],
      ),
    );
  }
}

class ZenomTag extends StatelessWidget {
  const ZenomTag(
      {super.key,
      required this.label,
      this.color = ZenomColors.muted,
      this.background = ZenomColors.surfaceSoft});

  final String label;
  final Color color;
  final Color background;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 4),
      decoration: BoxDecoration(
          color: background, borderRadius: BorderRadius.circular(5)),
      child: Text(label,
          style: TextStyle(
              color: color, fontSize: 9, fontWeight: FontWeight.w700)),
    );
  }
}

class CapabilityBadge extends StatelessWidget {
  const CapabilityBadge(this.status, {super.key, this.compact = false});

  final String status;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final normalized = status.toLowerCase();
    final ready = normalized == 'ready';
    final error = normalized == 'error';
    final color = ready
        ? ZenomColors.green
        : error
            ? ZenomColors.red
            : ZenomColors.amber;
    final background = ready
        ? const Color(0xFFEDF4ED)
        : error
            ? ZenomColors.redSoft
            : ZenomColors.amberSoft;
    return Container(
      padding: EdgeInsets.symmetric(
          horizontal: compact ? 6 : 8, vertical: compact ? 3 : 5),
      decoration: BoxDecoration(
          color: background, borderRadius: BorderRadius.circular(5)),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          Container(
              width: 5,
              height: 5,
              decoration: BoxDecoration(color: color, shape: BoxShape.circle)),
          const SizedBox(width: 5),
          Text(capabilityLabel(status),
              style: TextStyle(
                  color: color,
                  fontSize: compact ? 9 : 10,
                  fontWeight: FontWeight.w700)),
        ],
      ),
    );
  }
}

enum StatusTone { ready, pending, error, muted }

({String label, StatusTone tone}) storageStatusCopy(String status) {
  return switch (status) {
    'uploaded' => (label: 'Stored and verified', tone: StatusTone.ready),
    'already_exists' => (
        label: 'Already stored and verified',
        tone: StatusTone.ready
      ),
    'pending_upload' => (
        label: 'Upload pending verification',
        tone: StatusTone.pending
      ),
    'upload_failed' => (
        label: 'Storage could not be verified',
        tone: StatusTone.error
      ),
    'reconciliation_required' => (
        label: 'Storage needs reconciliation',
        tone: StatusTone.pending
      ),
    'deletion_pending' => (
        label: 'Deletion pending verification',
        tone: StatusTone.pending
      ),
    'deleted' => (label: 'Deleted from storage', tone: StatusTone.muted),
    'deletion_failed' => (
        label: 'Deletion needs review',
        tone: StatusTone.error
      ),
    _ => (label: 'Storage status unavailable', tone: StatusTone.pending),
  };
}

String formatBytes(int value) {
  if (value < 1024) return '$value B';
  if (value < 1024 * 1024) return '${(value / 1024).toStringAsFixed(1)} KB';
  return '${(value / (1024 * 1024)).toStringAsFixed(1)} MB';
}

String formatDate(DateTime? value, {String fallback = 'Date not confirmed'}) {
  if (value == null) return fallback;
  final local = value.toLocal();
  final month = <String>[
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec'
  ][local.month - 1];
  final minute = local.minute.toString().padLeft(2, '0');
  final hour =
      local.hour == 0 ? 12 : (local.hour > 12 ? local.hour - 12 : local.hour);
  final meridiem = local.hour >= 12 ? 'PM' : 'AM';
  return '$month ${local.day}, ${local.year} · $hour:$minute $meridiem';
}

String destinationLabel(String? providerId) {
  return switch (providerId) {
    'supabase_storage' => 'Private CaseSaathi storage',
    'google_drive_pro' ||
    'google_drive_plus' =>
      'Approved external Drive account',
    _ => 'Destination not confirmed',
  };
}

String capabilityLabel(String status) {
  return switch (status.toLowerCase()) {
    'ready' => 'Ready',
    'authorization_required' => 'Authorization required',
    'disabled' => 'Disabled',
    'error' => 'Provider error',
    _ => status.isEmpty ? 'Status unavailable' : status.replaceAll('_', ' '),
  };
}
