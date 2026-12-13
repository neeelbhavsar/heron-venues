import { describe, expect, it } from 'vitest';
import { decide, DEFAULT_RULE_NAME, ruleInputSchema, ruleMatches, type Rule, type RuleFacts } from '../../src/domain/rules.js';

const base: Omit<Rule, 'id' | 'name' | 'position' | 'conditions'> = {
  enabled: true,
  combinator: 'and',
  outcome_type: 'require_approval',
  required_approvals: 1,
  approver_group: 'managers',
  approver_user_ids: null,
  priority: 'normal',
  decline_reason: null,
};

const rule = (id: number, position: number, r: Partial<Rule>): Rule => ({ ...base, id, name: `Rule ${id}`, position, conditions: [], ...r });

const facts = (f: Partial<RuleFacts>): RuleFacts => ({ expected_attendees: 100, event_type: 'conference', room_id: 1, duration_hours: 4, ...f });

describe('approval rules', () => {
  const rules: Rule[] = [
    rule(1, 1, { conditions: [{ field: 'expected_attendees', op: 'gt', value: 250 }], required_approvals: 2, priority: 'high' }),
    rule(2, 2, { conditions: [{ field: 'event_type', op: 'eq', value: 'wedding' }], approver_group: 'admins' }),
    rule(3, 3, {
      conditions: [
        { field: 'room_id', op: 'eq', value: 7 },
        { field: 'duration_hours', op: 'gt', value: 6 },
      ],
      outcome_type: 'auto_decline',
      decline_reason: 'Too long for this room',
    }),
    rule(4, 4, { enabled: false, conditions: [{ field: 'event_type', op: 'eq', value: 'conference' }], priority: 'low' }),
  ];

  it('uses the first matching rule in order', () => {
    const d = decide(rules, facts({ expected_attendees: 300, event_type: 'wedding' }));
    expect(d.rule?.id).toBe(1);
    expect(d.outcome).toMatchObject({ type: 'require_approval', required: 2, group: 'managers', priority: 'high' });
  });

  it('auto-declines with the rule\'s reason', () => {
    const d = decide(rules, facts({ room_id: 7, duration_hours: 6.5 }));
    expect(d.outcome).toEqual({ type: 'auto_decline', reason: 'Too long for this room' });
  });

  it('skips disabled rules and falls back to the default', () => {
    const d = decide(rules, facts({}));
    expect(d.rule).toBeNull();
    expect(d.ruleName).toBe(DEFAULT_RULE_NAME);
    expect(d.outcome).toMatchObject({ required: 1, group: 'managers', priority: 'normal' });
  });

  it('supports OR, not-equals and is-one-of', () => {
    const or = { combinator: 'or' as const, conditions: [{ field: 'event_type' as const, op: 'eq' as const, value: 'concert' }, { field: 'expected_attendees' as const, op: 'lt' as const, value: 10 }] };
    expect(ruleMatches(or, facts({ event_type: 'concert' }))).toBe(true);
    expect(ruleMatches(or, facts({ expected_attendees: 5 }))).toBe(true);
    expect(ruleMatches(or, facts({}))).toBe(false);
    expect(ruleMatches({ combinator: 'and', conditions: [{ field: 'room_id', op: 'in', value: [1, 2] }] }, facts({ room_id: 2 }))).toBe(true);
    expect(ruleMatches({ combinator: 'and', conditions: [{ field: 'event_type', op: 'neq', value: 'wedding' }] }, facts({}))).toBe(true);
  });

  it('never matches a missing value except with not-equals', () => {
    const f = facts({ expected_attendees: null });
    expect(ruleMatches({ combinator: 'and', conditions: [{ field: 'expected_attendees', op: 'gt', value: 1 }] }, f)).toBe(false);
    expect(ruleMatches({ combinator: 'and', conditions: [{ field: 'expected_attendees', op: 'lt', value: 1000 }] }, f)).toBe(false);
    expect(ruleMatches({ combinator: 'and', conditions: [{ field: 'expected_attendees', op: 'neq', value: 5 }] }, f)).toBe(true);
  });

  it('validates rule input', () => {
    expect(ruleInputSchema.safeParse({ name: 'x', conditions: [], outcome_type: 'require_approval', required_approvals: 4, approver_group: 'managers', priority: 'normal' }).success).toBe(false);
    expect(ruleInputSchema.safeParse({ name: 'x', conditions: [], outcome_type: 'auto_decline' }).success).toBe(false);
    expect(
      ruleInputSchema.safeParse({ name: 'x', conditions: [], outcome_type: 'require_approval', required_approvals: 2, approver_group: 'users', approver_user_ids: [3], priority: 'urgent' }).success,
    ).toBe(false);
    expect(ruleInputSchema.safeParse({ name: 'x', conditions: [{ field: 'duration_hours', op: 'gt', value: 3 }], outcome_type: 'require_approval', required_approvals: 3, approver_group: 'admins', priority: 'low' }).success).toBe(true);
  });
});
