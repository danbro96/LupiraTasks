import { defineConfig, type InputFiltersOptions } from 'orval';
import { fetchClient, queryClient, resourceInvalidation } from '@danbro96/lupira-config-orval';

// One document — the BFF's own — in three flavours. The split is per call site, not per app:
// `query` is the member surface, `shared` the account-less share-link surface (its own target only
// because orval filters by tag), and `fetch` is for callers that own their caching and query keys —
// the app's sync engine and its own query roots.
//
// Models are generated once and shared by all three, so `clean` stays off. A mutation refreshes its
// own list tree (`/api/lists`); redeeming a share link adds a list.
const input = '../../openapi/LupiraTasksBff.json';
const schemas = './src/generated/models';
const streams = ['StreamListEvents', 'StreamSharedListEvents'];
const exceptShared: InputFiltersOptions = { mode: 'exclude', tags: ['Shared'], operationIds: streams, includeUnreferencedSchemas: true };
const sharedOnly: InputFiltersOptions = {
  tags: ['Shared'],
  operationIds: [new RegExp(`^(?!(${streams.join('|')})$)`)],
  includeUnreferencedSchemas: true,
};

export default defineConfig({
  query: queryClient({
    input,
    filters: exceptShared,
    target: './src/generated/query/client.ts',
    schemas,
    clean: false,
    query: { mutationInvalidates: resourceInvalidation([{ onMutations: ['redeemShare'], invalidates: ['listLists'] }], 2) },
  }),
  shared: queryClient({
    input,
    filters: sharedOnly,
    target: './src/generated/shared/client.ts',
    schemas,
    clean: false,
    query: { mutationInvalidates: resourceInvalidation([], 2) },
  }),
  fetch: fetchClient({
    input,
    filters: exceptShared,
    target: './src/generated/fetch/client.ts',
    schemas,
    clean: false,
  }),
});
