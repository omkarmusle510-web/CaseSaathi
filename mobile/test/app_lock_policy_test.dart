import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:zenom_mobile/app_lock_policy.dart';

void main() {
  late DateTime now;
  late AppLockPolicy policy;

  setUp(() {
    now = DateTime.utc(2026, 10, 25, 12);
    policy = AppLockPolicy(clock: () => now);
  });

  test('transient inactive state (dialogs, notification shade) does not lock',
      () {
    expect(policy.shouldLockOn(AppLifecycleState.inactive), isFalse);
    expect(policy.shouldLockOn(AppLifecycleState.resumed), isFalse);
  });

  test('backgrounding without a system picker locks immediately', () {
    expect(policy.shouldLockOn(AppLifecycleState.hidden), isTrue);
    expect(policy.shouldLockOn(AppLifecycleState.paused), isTrue);
    expect(policy.shouldLockOn(AppLifecycleState.detached), isTrue);
  });

  test('a system picker that returns within the grace period keeps the session',
      () {
    policy.beginExternalInteraction();
    expect(policy.shouldLockOn(AppLifecycleState.inactive), isFalse);
    expect(policy.shouldLockOn(AppLifecycleState.paused), isFalse);
    now = now.add(const Duration(seconds: 40));
    policy.endExternalInteraction();
    expect(policy.shouldLockOn(AppLifecycleState.resumed), isFalse);
  });

  test('returning after the grace period locks even during a picker', () {
    policy.beginExternalInteraction();
    expect(policy.shouldLockOn(AppLifecycleState.paused), isFalse);
    now = now.add(const Duration(minutes: 3, seconds: 1));
    expect(policy.shouldLockOn(AppLifecycleState.resumed), isTrue);
  });

  test('detached always locks, even during a picker', () {
    policy.beginExternalInteraction();
    expect(policy.shouldLockOn(AppLifecycleState.detached), isTrue);
  });

  test('backgrounding after the picker closes locks again', () {
    policy.beginExternalInteraction();
    policy.shouldLockOn(AppLifecycleState.paused);
    policy.shouldLockOn(AppLifecycleState.resumed);
    policy.endExternalInteraction();
    expect(policy.shouldLockOn(AppLifecycleState.paused), isTrue);
  });

  test('unbalanced end calls cannot create a lasting exemption', () {
    policy.endExternalInteraction();
    policy.endExternalInteraction();
    policy.beginExternalInteraction();
    policy.endExternalInteraction();
    expect(policy.inExternalInteraction, isFalse);
    expect(policy.shouldLockOn(AppLifecycleState.paused), isTrue);
  });
}
