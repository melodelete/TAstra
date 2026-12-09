export type DynamicTextField =
  | "title"
  | "artist"
  | "album_artist"
  | "album"
  | "genre";

export type DynamicNumericField =
  | "year"
  | "duration_seconds"
  | "play_count"
  | "rating";

export type DynamicExactField = "favorite" | "rated";

export type DynamicTextOperator = "contains" | "is" | "is_not";
export type DynamicNumericOperator = "eq" | "gte" | "lte";
export type DynamicExactOperator = "is" | "is_not";

export type DynamicCondition =
  | {
      kind: "text";
      field: DynamicTextField;
      operator: DynamicTextOperator;
      value: string;
    }
  | {
      kind: "numeric";
      field: DynamicNumericField;
      operator: DynamicNumericOperator;
      value: number;
    }
  | {
      kind: "exact";
      field: DynamicExactField;
      operator: DynamicExactOperator;
      value: boolean;
    };

export type DynamicSortField =
  | "title"
  | "artist"
  | "album"
  | "year"
  | "duration_seconds"
  | "play_count"
  | "rating";

export interface DynamicPlaylistRules {
  match: "all" | "any";
  conditions: DynamicCondition[];
  sort: {
    field: DynamicSortField;
    direction: "asc" | "desc";
  };
  limit: number | null;
}

export const DYNAMIC_TEXT_FIELDS: Array<{
  value: DynamicTextField;
  label: string;
}> = [
  { value: "title", label: "Title" },
  { value: "artist", label: "Artist" },
  { value: "album_artist", label: "Album artist" },
  { value: "album", label: "Album" },
  { value: "genre", label: "Genre" },
];

export const DYNAMIC_NUMERIC_FIELDS: Array<{
  value: DynamicNumericField;
  label: string;
}> = [
  { value: "year", label: "Year" },
  { value: "duration_seconds", label: "Duration (seconds)" },
  { value: "play_count", label: "Play count" },
  { value: "rating", label: "Rating" },
];

export const DYNAMIC_EXACT_FIELDS: Array<{
  value: DynamicExactField;
  label: string;
}> = [
  { value: "favorite", label: "Favorite" },
  { value: "rated", label: "Rated" },
];

export const DYNAMIC_SORT_FIELDS: Array<{
  value: DynamicSortField;
  label: string;
}> = [
  { value: "title", label: "Title" },
  { value: "artist", label: "Artist" },
  { value: "album", label: "Album" },
  { value: "year", label: "Year" },
  { value: "duration_seconds", label: "Duration" },
  { value: "play_count", label: "Play count" },
  { value: "rating", label: "Rating" },
];

export const DEFAULT_DYNAMIC_RULES: DynamicPlaylistRules = {
  match: "all",
  conditions: [
    { kind: "text", field: "artist", operator: "contains", value: "" },
  ],
  sort: { field: "title", direction: "asc" },
  limit: null,
};

export function newDynamicCondition(): DynamicCondition {
  return { kind: "text", field: "genre", operator: "contains", value: "" };
}

function cloneRules(rules: DynamicPlaylistRules): DynamicPlaylistRules {
  return JSON.parse(JSON.stringify(rules)) as DynamicPlaylistRules;
}

export function parseDynamicRules(
  rulesJson: string | null | undefined,
): DynamicPlaylistRules {
  if (!rulesJson) return cloneRules(DEFAULT_DYNAMIC_RULES);
  try {
    const parsed = JSON.parse(rulesJson) as Partial<DynamicPlaylistRules>;
    return {
      match: parsed.match === "any" ? "any" : "all",
      conditions: Array.isArray(parsed.conditions)
        ? parsed.conditions
        : cloneRules(DEFAULT_DYNAMIC_RULES).conditions,
      sort: {
        field: parsed.sort?.field ?? "title",
        direction: parsed.sort?.direction === "desc" ? "desc" : "asc",
      },
      limit:
        typeof parsed.limit === "number" && parsed.limit > 0
          ? parsed.limit
          : null,
    };
  } catch {
    return cloneRules(DEFAULT_DYNAMIC_RULES);
  }
}

export function serializeDynamicRules(rules: DynamicPlaylistRules): string {
  return JSON.stringify(rules);
}

export function conditionIsComplete(condition: DynamicCondition): boolean {
  if (condition.kind === "text") return condition.value.trim().length > 0;
  if (condition.kind === "numeric") return Number.isFinite(condition.value);
  return true;
}
