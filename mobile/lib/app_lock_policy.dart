import 'package:flutter/widgets.dart';

// System pickers/permission prompts pause the Android activity; defer locking for them, bounded by a grace period.
class AppLockPolicy {
  AppLockPolicy({
    DateTime Function()? clock,
    this.externalInteractionGrace = const Duration(minutes: 3),
  }) : _clock = clock ?? DateTime.now;

  final DateTime Function() _clock;
  final Duration externalInteractionGrace;
  int _externalDepth = 0;
  DateTime? _backgroundedAt;

  bool get inExternalInteraction => _externalDepth > 0;

  void beginExternalInteraction() => _externalDepth++;

  void endExternalInteraction() {
    if (_externalDepth > 0) _externalDepth--;
  }

  bool shouldLockOn(AppLifecycleState state) {
    switch (state) {
      case AppLifecycleState.inactive:
        return false;
      case AppLifecycleState.hidden:
      case AppLifecycleState.paused:
        if (inExternalInteraction) {
          _backgroundedAt ??= _clock();
          return false;
        }
        return true;
      case AppLifecycleState.detached:
        return true;
      case AppLifecycleState.resumed:
        final since = _backgroundedAt;
        _backgroundedAt = null;
        return since != null &&
            _clock().difference(since) > externalInteractionGrace;
    }
  }

  void reset() {
    _externalDepth = 0;
    _backgroundedAt = null;
  }
}
