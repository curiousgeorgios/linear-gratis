import { linearFetch } from '@/lib/linear-endpoint';

type GraphQLResult<T> = { data?: T; errors?: Array<{ message: string }> };

export async function linearRequest<T>(token: string, query: string, variables: Record<string, unknown>, idempotencyKey?: string): Promise<T> {
  const response = await linearFetch(token, { query, variables }, { idempotencyKey, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Linear returned ${response.status}`);
  const result = await response.json() as GraphQLResult<T>;
  if (result.errors?.length || !result.data) throw new Error(result.errors?.map(error => error.message).join('; ') || 'Linear returned no data');
  return result.data;
}
