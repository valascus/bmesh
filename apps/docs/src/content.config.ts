import { glob } from "astro/loaders";
import { defineCollection } from "astro:content";
import { z } from "astro/zod";

const docs = defineCollection({
  loader: glob({ base: "./src/content/docs", pattern: "**/*.{md,mdx}" }),
  schema: z.object({
    title: z.string(),
    summary: z.string().default(""),
    group: z.enum(["start", "concepts", "features", "reference", "internals"]).default("features"),
    order: z.number().default(100),
  }),
});

export const collections = { docs };
