export function grantPolicyIdentity(grants: unknown): string;
export function providerSecondsPlan(snapshot: Record<string, unknown>): {
  before_product_grants: unknown[];
  product_grants: unknown[];
  wallets: {customer_id: string; before: number; expected_after: number; adjustment: number; operation_key: string}[];
};
