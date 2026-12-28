import { resolveLinearToken } from '@/lib/linear-connection';

export type PublicFormLinearTokenLookup = {
  id: string;
  user_id?: string | null;
  organisation_id?: string | null;
  linear_connection_id?: string | null;
};

export function resolveLinearTokenForForm(form: PublicFormLinearTokenLookup): Promise<string | null> {
  return resolveLinearToken(form, 'customer_request_forms');
}
