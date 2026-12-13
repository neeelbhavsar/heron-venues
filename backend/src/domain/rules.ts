import { z } from 'zod';
import { EVENT_TYPES, PRIORITIES, type EventType, type Priority } from './types.js';

/**
 * Approval rules. Each organisation's Admins keep an ordered list; when a hold
 * is placed the first enabled rule whose conditions match decides. Rules are
 * data (JSON conditions), so Admins change them in the app without code changes.
 */

export const RULE_FIELDS = ['expected_attendees', 'event_type', 'room_id', 'duration_hours'] as const;
export type RuleField = (typeof RULE_FIELDS)[number];
export const OPERATORS = ['eq', 'neq', 'gt', 'lt', 'in'] as const;
export type Operator = (typeof OPERATORS)[number];

const OPS_BY_FIELD: Record<RuleField, Operator[]> = {
  expected_attendees: ['eq', 'neq', 'gt', 'lt', 'in'],
  duration_hours: ['eq', 'neq', 'gt', 'lt', 'in'],
  event_type: ['eq', 'neq', 'in'],
  room_id: ['eq', 'neq', 'in'],
};

export const conditionSchema = z
  .object({
    field: z.enum(RULE_FIELDS),
    op: z.enum(OPERATORS),
    value: z.union([z.number(), z.string(), z.array(z.union([z.number(), z.string()])).min(1).max(200)]),
  })
  .superRefine((c, ctx) => {
    if (!OPS_BY_FIELD[c.field].includes(c.op)) {
      ctx.addIssue({ code: 'custom', message: `"${c.op}" can't be used with ${c.field}` });
      return;
    }
    if ((c.op === 'in') !== Array.isArray(c.value)) {
      ctx.addIssue({ code: 'custom', message: c.op === 'in' ? '"is one of" needs a list of values' : 'Only "is one of" takes a list' });
      return;
    }
    const values = Array.isArray(c.value) ? c.value : [c.value];
    for (const v of values) {
      const ok =
        c.field === 'event_type'
          ? EVENT_TYPES.includes(v as EventType)
          : c.field === 'room_id'
            ? Number.isInteger(v) && (v as number) > 0
            : typeof v === 'number' && Number.isFinite(v) && v >= 0;
      if (!ok) ctx.addIssue({ code: 'custom', message: `Invalid value ${JSON.stringify(v)} for ${c.field}` });
    }
  });

export type Condition = z.infer<typeof conditionSchema>;

export const ruleInputSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    enabled: z.boolean().default(true),
    combinator: z.enum(['and', 'or']).default('and'),
    conditions: z.array(conditionSchema).max(20),
    outcome_type: z.enum(['require_approval', 'auto_decline']),
    required_approvals: z.number().int().min(1).max(3).nullish(),
    approver_group: z.enum(['managers', 'admins', 'users']).nullish(),
    approver_user_ids: z.array(z.number().int().positive()).max(50).nullish(),
    priority: z.enum(PRIORITIES).nullish(),
    decline_reason: z.string().trim().max(2000).nullish(),
  })
  .superRefine((r, ctx) => {
    if (r.outcome_type === 'require_approval') {
      if (!r.required_approvals) ctx.addIssue({ code: 'custom', path: ['required_approvals'], message: 'Choose 1 to 3 approvals' });
      if (!r.approver_group) ctx.addIssue({ code: 'custom', path: ['approver_group'], message: 'Choose who approves' });
      if (!r.priority) ctx.addIssue({ code: 'custom', path: ['priority'], message: 'Choose a priority' });
      if (r.approver_group === 'users' && (!r.approver_user_ids || r.approver_user_ids.length === 0))
        ctx.addIssue({ code: 'custom', path: ['approver_user_ids'], message: 'Pick at least one person' });
      if (r.approver_group === 'users' && r.approver_user_ids && r.required_approvals && new Set(r.approver_user_ids).size < r.required_approvals)
        ctx.addIssue({ code: 'custom', path: ['approver_user_ids'], message: 'Pick at least as many people as approvals required' });
    } else if (!r.decline_reason) {
      ctx.addIssue({ code: 'custom', path: ['decline_reason'], message: 'Give a reason for the automatic decline' });
    }
  });

export type RuleInput = z.infer<typeof ruleInputSchema>;

export type ApproverGroup = 'managers' | 'admins' | 'users';

export interface Rule {
  id: number;
  name: string;
  position: number;
  enabled: boolean;
  combinator: 'and' | 'or';
  conditions: Condition[];
  outcome_type: 'require_approval' | 'auto_decline';
  required_approvals: number | null;
  approver_group: ApproverGroup | null;
  approver_user_ids: number[] | null;
  priority: Priority | null;
  decline_reason: string | null;
}

/** The booking values a rule can look at. */
export interface RuleFacts {
  expected_attendees: number | null;
  event_type: EventType | null;
  room_id: number | null;
  /** Real elapsed hours between start and end (clock changes included). */
  duration_hours: number | null;
}

/**
 * Missing values never satisfy equals / greater than / less than / is one of,
 * and always satisfy does not equal. So a booking with no attendee count does
 * not match "attendees > 200".
 */
export function conditionMatches(c: Condition, facts: RuleFacts): boolean {
  const actual = facts[c.field];
  if (actual === null || actual === undefined) return c.op === 'neq';
  const eq = (a: unknown, b: unknown) => (typeof a === 'number' || typeof b === 'number' ? Number(a) === Number(b) : a === b);
  switch (c.op) {
    case 'eq':
      return eq(actual, c.value);
    case 'neq':
      return !eq(actual, c.value);
    case 'gt':
      return Number(actual) > Number(c.value);
    case 'lt':
      return Number(actual) < Number(c.value);
    case 'in':
      return (c.value as unknown[]).some((v) => eq(actual, v));
  }
}

/** A rule with no conditions matches everything (useful as a catch-all). */
export function ruleMatches(rule: Pick<Rule, 'combinator' | 'conditions'>, facts: RuleFacts): boolean {
  if (rule.conditions.length === 0) return true;
  return rule.combinator === 'and'
    ? rule.conditions.every((c) => conditionMatches(c, facts))
    : rule.conditions.some((c) => conditionMatches(c, facts));
}

export interface Decision {
  rule: Rule | null;
  ruleName: string;
  outcome:
    | { type: 'require_approval'; required: number; group: ApproverGroup; userIds: number[]; priority: Priority }
    | { type: 'auto_decline'; reason: string };
}

export const DEFAULT_RULE_NAME = 'Default: one approval from any Manager';

/** Rules are checked in order; the first enabled rule that matches decides. */
export function decide(rules: Rule[], facts: RuleFacts): Decision {
  const ordered = [...rules].sort((a, b) => a.position - b.position || a.id - b.id);
  for (const rule of ordered) {
    if (!rule.enabled || !ruleMatches(rule, facts)) continue;
    if (rule.outcome_type === 'auto_decline') {
      return { rule, ruleName: rule.name, outcome: { type: 'auto_decline', reason: rule.decline_reason ?? 'Declined by approval rule' } };
    }
    return {
      rule,
      ruleName: rule.name,
      outcome: {
        type: 'require_approval',
        required: rule.required_approvals ?? 1,
        group: rule.approver_group ?? 'managers',
        userIds: rule.approver_user_ids ?? [],
        priority: rule.priority ?? 'normal',
      },
    };
  }
  return {
    rule: null,
    ruleName: DEFAULT_RULE_NAME,
    outcome: { type: 'require_approval', required: 1, group: 'managers', userIds: [], priority: 'normal' },
  };
}

/**
 * Compiles a rule's conditions to SQL over `bookings b`, with the same
 * semantics as ruleMatches. Used to preview which existing bookings a draft
 * rule would match without loading them into memory.
 */
export function ruleToSql(rule: Pick<Rule, 'combinator' | 'conditions'>): { sql: string; params: unknown[] } {
  if (rule.conditions.length === 0) return { sql: '1=1', params: [] };
  const params: unknown[] = [];
  const parts = rule.conditions.map((c) => {
    const col = c.field === 'duration_hours' ? '(b.duration_minutes / 60)' : `b.${c.field}`;
    params.push(c.value);
    switch (c.op) {
      case 'eq':
        return `(${col} IS NOT NULL AND ${col} = ?)`;
      case 'neq':
        return `(${col} IS NULL OR ${col} <> ?)`;
      case 'gt':
        return `(${col} IS NOT NULL AND ${col} > ?)`;
      case 'lt':
        return `(${col} IS NOT NULL AND ${col} < ?)`;
      case 'in':
        return `(${col} IS NOT NULL AND ${col} IN (?))`;
    }
  });
  return { sql: `(${parts.join(rule.combinator === 'and' ? ' AND ' : ' OR ')})`, params };
}

export function rowToRule(r: any): Rule {
  const json = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v);
  return {
    id: r.id,
    name: r.name,
    position: r.position,
    enabled: !!r.enabled,
    combinator: r.combinator,
    conditions: json(r.conditions) ?? [],
    outcome_type: r.outcome_type,
    required_approvals: r.required_approvals,
    approver_group: r.approver_group,
    approver_user_ids: json(r.approver_user_ids),
    priority: r.priority,
    decline_reason: r.decline_reason,
  };
}

export function factsOf(b: { expected_attendees: number | null; event_type: EventType | null; room_id: number | null; duration_minutes: number | null }): RuleFacts {
  return {
    expected_attendees: b.expected_attendees,
    event_type: b.event_type,
    room_id: b.room_id,
    duration_hours: b.duration_minutes === null || b.duration_minutes === undefined ? null : b.duration_minutes / 60,
  };
}
