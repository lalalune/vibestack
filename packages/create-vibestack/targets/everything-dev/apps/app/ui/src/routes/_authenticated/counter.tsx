import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { counterQueryKeys } from "@/lib/queries";
import "../../styles.css";

export const Route = createFileRoute("/_authenticated/counter")({
  staticData: {
    nav: {
      label: "Counter",
      icon: "hash",
      order: 90,
    },
  },
  head: () => ({
    meta: [{ title: "Counter" }],
  }),
  component: CounterPage,
});

function CounterPage() {
  const queryClient = useQueryClient();
  const api = useRouter().options.context.apiClient;
  const count = useQuery({
    queryKey: counterQueryKeys.all,
    queryFn: () => api.status(),
  });
  const move = useMutation({
    mutationFn: async (event: "increment" | "decrement" | "reset") => (await api[event]()).count,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: counterQueryKeys.all }),
  });

  return (
    <main className="mx-auto w-full max-w-md p-6">
      <h1 className="mb-1 text-lg font-medium">Counter</h1>
      <p className="mb-6 text-sm text-muted-foreground">
        A proved count: what the API refuses, the rules refused.
      </p>
      <p className="text-4xl font-semibold" data-testid="counter.count">
        {count.data?.count ?? "…"}
      </p>
      <div className="mt-6 flex gap-2">
        <button
          className="h-9 rounded-md border bg-background px-3 text-sm"
          data-testid="counter.increment"
          onClick={() => move.mutate("increment")}
        >
          +1
        </button>
        <button
          className="h-9 rounded-md border bg-background px-3 text-sm"
          data-testid="counter.decrement"
          onClick={() => move.mutate("decrement")}
        >
          −1
        </button>
        <button
          className="h-9 rounded-md border bg-background px-3 text-sm"
          data-testid="counter.reset"
          onClick={() => move.mutate("reset")}
        >
          Reset
        </button>
      </div>
      {move.isError ? (
        <p className="mt-4 text-sm text-destructive" data-testid="counter.refusal">
          {move.error.message}
        </p>
      ) : null}
    </main>
  );
}
