
import type { IntentId } from '../types/common.js';

export const INTENT_CATALOG: Readonly<Record<IntentId, string>> = {
  POLICY_LOOKUP: 'Asks what an official company policy, rule, or standard states.',
  PROCEDURE_HOWTO: 'Asks how to complete a workplace task.',
  ENTITLEMENT_LIMIT: 'Asks about a general allowance, quota, budget, or threshold.',
  PERSONAL_STATUS_ELIGIBILITY: 'Requires a specific person’s record, balance, approval status, or claim.',
  CONTACT_OWNER: 'Asks who approves, owns, or handles a request or system.',
  IT_TROUBLESHOOT: 'Asks how to diagnose or fix a software, access, or hardware issue.',
  BENEFITS_PAYROLL: 'Asks about general insurance, payroll schedules, tax forms, or enrollment rules.',
  TRAVEL_EXPENSE: 'Asks about corporate travel booking, per-diem limits, receipts, or expense rules.',
  FINANCE_ACCOUNTING: 'Asks about invoices, vendor or supplier payments, purchase orders, budgets, accounts payable or receivable, refunds, or finance approvals.',
  CUSTOMER_SERVICE: 'A customer asks about an order, delivery, subscription, billing plan, return, warranty, or product support.',
  ACCESS_REQUEST: 'Asks to obtain, change or revoke access, permissions, licences, or accounts for a system or facility.',
  WELLBEING_SUPPORT: 'Describes how they feel or a personal situation (unwell, stressed, bereaved, overwhelmed) and needs support options such as leave, wellbeing resources or who to inform.',
  OUT_OF_SCOPE: 'A substantive request clearly unrelated to enterprise policies, IT, HR, or operations.',
  OTHER: 'A standalone social message, an enterprise request or transformation without a matching template, or an unclear intent.',
};
