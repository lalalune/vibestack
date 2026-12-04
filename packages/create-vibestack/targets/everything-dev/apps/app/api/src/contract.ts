import "@orpc/openapi/extensions/route";
import { oc } from "@orpc/contract";
import { BAD_REQUEST } from "every-plugin/errors";
import { z } from "zod";

const Count = z.object({ count: z.number().int() });

export const contract = oc.router({
  status: oc
    .route({ method: "GET", path: "/counter" })
    .output(Count),

  increment: oc
    .route({ method: "POST", path: "/counter/increment" })
    .output(Count)
    .errors({ BAD_REQUEST }),

  decrement: oc
    .route({ method: "POST", path: "/counter/decrement" })
    .output(Count)
    .errors({ BAD_REQUEST }),

  reset: oc
    .route({ method: "POST", path: "/counter/reset" })
    .output(Count)
    .errors({ BAD_REQUEST }),
});

export type ContractType = typeof contract;
