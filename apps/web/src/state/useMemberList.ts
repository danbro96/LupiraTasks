import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@danbro96/lupira-http/apiError';
import {
  deleteListItem,
  getListListItemsQueryKey,
  listListItems,
  updateListItem,
  createListItem,
  completeItem,
  moveItem,
  reopenItem,
} from '@lupira/tasks-api/query/items';
import { getGetListQueryKey, useGetList } from '@lupira/tasks-api/query/lists';
import { ItemStatus } from '@lupira/tasks-api/models';
import type { CreateItemRequest, ItemDto, ListDto, TagDto, UpdateItemRequest } from '@lupira/tasks-api/models';
import type { Due } from '@lupira/tasks-domain/dueDate';
import { newId } from '@lupira/tasks-domain/ids';
import { descendantIds, nextChildSortOrder, topSortOrder } from '@lupira/tasks-domain/itemTree';
import { useRemoteChanges } from './useRemoteChanges';
import { useListEvents } from './useListEvents';
import { useListPollInterval } from './usePollInterval';

// Member-surface controller — the authenticated analogue of useSharedList. Same return shape
// (`{ query, list, items, canEdit, tagsById, actions, members }`) so the same task UI renders it.
// List metadata + items are two queries; mutations patch the items cache optimistically and refetch
// on settle. `canEdit` derives from the caller's own role (Owner/Editor), unlike the share surface's
// access flag.

const TERMINAL = new Set([400, 401, 403, 404]);
const nowIso = () => new Date().toISOString();

type Ctx = { previous?: ItemDto[] };

export function useMemberList(listId: string) {
  const qc = useQueryClient();
  const itemsKey = useMemo(() => getListListItemsQueryKey(listId), [listId]);

  const retry = (count: number, err: unknown) =>
    !(err instanceof ApiError && TERMINAL.has(err.status)) && count < 2;

  const { changes, absorb, emit } = useRemoteChanges<ItemDto>(listId);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: itemsKey });
    qc.invalidateQueries({ queryKey: getGetListQueryKey(listId) });
  };
  const stream = useListEvents(`/api/lists/${listId}/events`, refresh, refresh);
  const pollInterval = useListPollInterval();
  const refetchInterval = stream === 'live' ? false : pollInterval;

  // Refetched on each list stream change, and polled while the stream is down, so another member's
  // edits appear without a manual refresh. refetchIntervalInBackground is left at its default (false)
  // so a hidden tab stops polling. Meta is refetched too: a remote rename / recolor / tag / member
  // change matters, and `members` is what puts a name on the notice.
  const metaQuery = useGetList<ListDto, ApiError>(listId, { query: { retry, refetchInterval } });
  // Hand-rolled rather than the generated hook so `emit` can sit in queryFn: only a network result may
  // announce a change, and setQueryData never runs queryFn.
  const itemsQuery = useQuery({
    queryKey: itemsKey,
    queryFn: async () => {
      const rows = await listListItems(listId);
      emit(rows);
      return rows;
    },
    retry,
    refetchInterval,
  });

  const list = metaQuery.data;
  const items = itemsQuery.data ?? [];
  const members = list?.members ?? [];
  const tagsById = new Map<string, TagDto>((list?.tags ?? []).map(t => [t.id, t]));

  const myRole = list?.access;
  const canEdit = myRole === 'Owner' || myRole === 'Editor';

  // A combined view of the two queries so the screen has one loading/error/refetch surface.
  const query = {
    isLoading: metaQuery.isLoading || itemsQuery.isLoading,
    isError: metaQuery.isError || itemsQuery.isError,
    error: (metaQuery.error ?? itemsQuery.error) as unknown,
    refetch: () => {
      metaQuery.refetch().catch(reportError);
      itemsQuery.refetch().catch(reportError);
    },
  };

  function optimistic<V>(apply: (items: ItemDto[], vars: V) => ItemDto[]) {
    return {
      onMutate: async (vars: V): Promise<Ctx> => {
        await qc.cancelQueries({ queryKey: itemsKey });
        const previous = qc.getQueryData<ItemDto[]>(itemsKey);
        if (previous) {
          const patched = apply(previous, vars);
          qc.setQueryData<ItemDto[]>(itemsKey, patched);
          absorb(patched); // the user's own edit — never announce it back to them
        }
        return { previous };
      },
      onError: (_err: unknown, _vars: V, ctx: Ctx | undefined) => {
        if (ctx?.previous) {
          qc.setQueryData(itemsKey, ctx.previous);
          absorb(ctx.previous); // rolled back — the snapshot must follow, or the next poll "changes" it back
        }
      },
      onSettled: () => {
        qc.invalidateQueries({ queryKey: itemsKey });
        qc.invalidateQueries({ queryKey: getGetListQueryKey(listId) });
      },
    };
  }

  const addMut = useMutation<ItemDto, unknown, CreateItemRequest, Ctx>({
    mutationFn: body => createListItem(listId, { occurredAt: nowIso(), ...body }),
    ...optimistic<CreateItemRequest>((curr, body) => [
      ...curr,
      {
        id: body.id,
        listId,
        parentItemId: body.parentItemId ?? null,
        title: body.title,
        status: ItemStatus.Open,
        notes: null,
        completed: false,
        completedAt: null,
        dueOn: body.dueOn ?? null,
        dueAt: body.dueAt ?? null,
        quantity: body.quantity ?? null,
        unit: body.unit ?? null,
        priority: body.priority ?? 0,
        assignee: null,
        tags: body.tagIds ?? [],
        sortOrder: body.sortOrder,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      },
    ]),
  });

  const updateMut = useMutation<ItemDto, unknown, { itemId: string; body: UpdateItemRequest }, Ctx>({
    mutationFn: ({ itemId, body }) => updateListItem(listId, itemId, { occurredAt: nowIso(), ...body }),
    ...optimistic<{ itemId: string; body: UpdateItemRequest }>((curr, { itemId, body }) =>
      curr.map(it => {
        if (it.id !== itemId) return it;
        const next = { ...it };
        if (body.titleProvided && body.title != null) next.title = body.title;
        if (body.notesProvided) next.notes = body.notes ?? null;
        if (body.dueAtProvided) {
          next.dueOn = body.dueOn ?? null;
          next.dueAt = body.dueAt ?? null;
        }
        if (body.quantityProvided) {
          next.quantity = body.quantity ?? null;
          next.unit = body.unit ?? null;
        }
        if (body.priorityProvided) next.priority = body.priority ?? 0;
        if (body.assigneeEmailProvided) {
          // Set-by-email still, but the item carries a PersonRef — resolve it from the roster so the
          // picker stays on the right member until the settle-refetch replaces it with the server's.
          const email = body.assigneeEmail ?? null;
          const match = email ? members.find(m => m.email.toLowerCase() === email.toLowerCase()) : undefined;
          next.assignee = match
            ? { principalId: match.principalId, email: match.email, displayName: match.displayName }
            : email
              ? { principalId: '', email, displayName: null }
              : null;
        }
        if (body.addTagIds?.length) next.tags = Array.from(new Set([...it.tags, ...body.addTagIds]));
        if (body.removeTagIds?.length) next.tags = it.tags.filter(t => !body.removeTagIds!.includes(t));
        return next;
      }),
    ),
  });

  // Only id+completed: the UI passes the surface-agnostic ListItem, not the full member ItemDto.
  const toggleMut = useMutation<ItemDto, unknown, { id: string; completed: boolean }, Ctx>({
    mutationFn: item =>
      item.completed
        ? reopenItem(listId, item.id, { occurredAt: nowIso() })
        : completeItem(listId, item.id, { occurredAt: nowIso() }),
    ...optimistic<{ id: string; completed: boolean }>((curr, item) =>
      curr.map(it =>
        it.id === item.id ? { ...it, completed: !item.completed, completedAt: item.completed ? null : nowIso() } : it,
      ),
    ),
  });

  const moveMut = useMutation<
    ItemDto,
    unknown,
    { itemId: string; sortOrder: string; parentItemId: string | null },
    Ctx
  >({
    mutationFn: ({ itemId, sortOrder, parentItemId }) =>
      moveItem(listId, itemId, { sortOrder, parentItemId, occurredAt: nowIso() }),
    ...optimistic<{ itemId: string; sortOrder: string; parentItemId: string | null }>((curr, { itemId, sortOrder, parentItemId }) =>
      curr.map(it => (it.id === itemId ? { ...it, sortOrder, parentItemId } : it)),
    ),
  });

  const deleteMut = useMutation<void, unknown, { ids: string[] }, Ctx>({
    mutationFn: ({ ids }) =>
      Promise.all(ids.map(id => deleteListItem(listId, id, { occurredAt: nowIso() }))).then(() => undefined),
    ...optimistic<{ ids: string[] }>((curr, { ids }) => curr.filter(it => !ids.includes(it.id))),
  });

  const actions = {
    addTask(title: string, parentItemId: string | null = null) {
      const sortOrder = parentItemId ? nextChildSortOrder(items, parentItemId) : topSortOrder(items);
      addMut.mutate({ id: newId(), title, sortOrder, parentItemId });
    },
    rename(itemId: string, title: string) {
      updateMut.mutate({ itemId, body: { title, titleProvided: true } });
    },
    setNotes(itemId: string, notes: string | null) {
      updateMut.mutate({ itemId, body: { notes, notesProvided: true } });
    },
    setDue(itemId: string, due: Due) {
      updateMut.mutate({ itemId, body: { dueOn: due.dueOn, dueAt: due.dueAt, dueAtProvided: true } });
    },
    setQuantity(itemId: string, quantity: number | null, unit: string | null) {
      updateMut.mutate({ itemId, body: { quantity, unit, quantityProvided: true } });
    },
    setPriority(itemId: string, priority: number) {
      updateMut.mutate({ itemId, body: { priority, priorityProvided: true } });
    },
    setAssignee(itemId: string, email: string | null) {
      updateMut.mutate({ itemId, body: { assigneeEmail: email, assigneeEmailProvided: true } });
    },
    toggleTag(itemId: string, tagId: string, on: boolean) {
      updateMut.mutate({ itemId, body: on ? { addTagIds: [tagId] } : { removeTagIds: [tagId] } });
    },
    toggleComplete(item: { id: string; completed: boolean }) {
      toggleMut.mutate({ id: item.id, completed: item.completed });
    },
    move(itemId: string, sortOrder: string, parentItemId: string | null) {
      moveMut.mutate({ itemId, sortOrder, parentItemId });
    },
    remove(item: { id: string }) {
      deleteMut.mutate({ ids: [item.id, ...descendantIds(items, item.id)] });
    },
  };

  return { query, list, items, canEdit, tagsById, members, actions, changes, live: stream === 'live' };
}
