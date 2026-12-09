import { useState, type FormEvent, type ReactNode } from "react";
import { Plus, Sparkles, Trash2, X } from "lucide-react";
import {
  DYNAMIC_EXACT_FIELDS,
  DYNAMIC_NUMERIC_FIELDS,
  DYNAMIC_SORT_FIELDS,
  DYNAMIC_TEXT_FIELDS,
  conditionIsComplete,
  newDynamicCondition,
  type DynamicCondition,
  type DynamicExactField,
  type DynamicExactOperator,
  type DynamicNumericField,
  type DynamicNumericOperator,
  type DynamicPlaylistRules,
  type DynamicSortField,
  type DynamicTextField,
  type DynamicTextOperator,
} from "../../lib/dynamicPlaylist";

interface DynamicPlaylistEditorProps {
  initialName: string;
  initialRules: DynamicPlaylistRules;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSave: (name: string, rules: DynamicPlaylistRules) => void;
}

const FIELD_OPTIONS: Array<{
  value: string;
  label: string;
  group: string;
}> = [
  ...DYNAMIC_TEXT_FIELDS.map((field) => ({
    value: `text:${field.value}`,
    label: field.label,
    group: "Text",
  })),
  ...DYNAMIC_NUMERIC_FIELDS.map((field) => ({
    value: `numeric:${field.value}`,
    label: field.label,
    group: "Numbers",
  })),
  ...DYNAMIC_EXACT_FIELDS.map((field) => ({
    value: `exact:${field.value}`,
    label: field.label,
    group: "Status",
  })),
];

const FIELD_GROUPS = ["Text", "Numbers", "Status"] as const;

function conditionFieldKey(condition: DynamicCondition): string {
  return `${condition.kind}:${condition.field}`;
}

function conditionFromFieldKey(key: string): DynamicCondition {
  const [kind, field] = key.split(":") as ["text" | "numeric" | "exact", string];
  if (kind === "numeric") {
    return {
      kind: "numeric",
      field: field as DynamicNumericField,
      operator: "gte",
      value: 0,
    };
  }
  if (kind === "exact") {
    return {
      kind: "exact",
      field: field as DynamicExactField,
      operator: "is",
      value: true,
    };
  }
  return {
    kind: "text",
    field: field as DynamicTextField,
    operator: "contains",
    value: "",
  };
}

function SelectField({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label className="dynamic-rule-control">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function DynamicPlaylistEditor({
  initialName,
  initialRules,
  busy,
  error,
  onCancel,
  onSave,
}: DynamicPlaylistEditorProps) {
  const [name, setName] = useState(initialName);
  const [rules, setRules] = useState<DynamicPlaylistRules>(() =>
    JSON.parse(JSON.stringify(initialRules)) as DynamicPlaylistRules,
  );

  const updateCondition = (
    index: number,
    condition: DynamicCondition,
  ) => {
    setRules((current) => {
      const conditions = [...current.conditions];
      conditions[index] = condition;
      return { ...current, conditions };
    });
  };

  const removeCondition = (index: number) => {
    setRules((current) => ({
      ...current,
      conditions: current.conditions.filter((_, i) => i !== index),
    }));
  };

  const complete =
    rules.conditions.length > 0 &&
    rules.conditions.every(conditionIsComplete);
  const validLimit =
    rules.limit === null ||
    (Number.isInteger(rules.limit) &&
      rules.limit >= 1 &&
      rules.limit <= 5000);
  const canSave = name.trim().length > 0 && complete && validLimit && !busy;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSave) return;
    onSave(name.trim(), rules);
  };

  return (
    <div
      className="modal-overlay"
      role="presentation"
      onClick={onCancel}
    >
      <form
        className="modal-content dynamic-playlist-modal"
        onClick={(event) => event.stopPropagation()}
        onSubmit={submit}
      >
        <div className="modal-header">
          <div>
            <span className="dynamic-playlist-eyebrow">
              <Sparkles size={12} /> Smart playlist
            </span>
            <h2>{initialName ? "Edit smart playlist" : "New smart playlist"}</h2>
          </div>
          <button
            type="button"
            className="modal-close"
            onClick={onCancel}
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        <label className="dynamic-playlist-name">
          <span>Name</span>
          <input
            className="settings-select"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Recently added jazz"
            autoFocus
          />
        </label>

        <div className="dynamic-playlist-match">
          <span>Match</span>
          <select
            className="settings-select"
            value={rules.match}
            onChange={(event) =>
              setRules((current) => ({
                ...current,
                match: event.target.value === "any" ? "any" : "all",
              }))
            }
          >
            <option value="all">all rules</option>
            <option value="any">any rule</option>
          </select>
        </div>

        <div className="dynamic-rule-list">
          {rules.conditions.map((condition, index) => (
            <div className="dynamic-rule-row" key={index}>
              <SelectField label={`Rule ${index + 1}`}>
                <select
                  className="settings-select"
                  value={conditionFieldKey(condition)}
                  onChange={(event) =>
                    updateCondition(
                      index,
                      conditionFromFieldKey(event.target.value),
                    )
                  }
                >
                  {FIELD_GROUPS.map((group) => (
                    <optgroup key={group} label={group}>
                      {FIELD_OPTIONS.filter(
                        (option) => option.group === group,
                      ).map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </SelectField>

              <SelectField label="Condition">
                {condition.kind === "text" && (
                  <select
                    className="settings-select"
                    value={condition.operator}
                    onChange={(event) =>
                      updateCondition(index, {
                        ...condition,
                        operator: event.target.value as DynamicTextOperator,
                      })
                    }
                  >
                    <option value="contains">contains</option>
                    <option value="is">is</option>
                    <option value="is_not">is not</option>
                  </select>
                )}
                {condition.kind === "numeric" && (
                  <select
                    className="settings-select"
                    value={condition.operator}
                    onChange={(event) =>
                      updateCondition(index, {
                        ...condition,
                        operator: event.target.value as DynamicNumericOperator,
                      })
                    }
                  >
                    <option value="eq">is</option>
                    <option value="gte">is at least</option>
                    <option value="lte">is at most</option>
                  </select>
                )}
                {condition.kind === "exact" && (
                  <select
                    className="settings-select"
                    value={condition.operator}
                    onChange={(event) =>
                      updateCondition(index, {
                        ...condition,
                        operator: event.target.value as DynamicExactOperator,
                      })
                    }
                  >
                    <option value="is">is</option>
                    <option value="is_not">is not</option>
                  </select>
                )}
              </SelectField>

              <SelectField label="Value">
                {condition.kind === "text" && (
                  <input
                    className="settings-select"
                    value={condition.value}
                    onChange={(event) =>
                      updateCondition(index, {
                        ...condition,
                        value: event.target.value,
                      })
                    }
                    placeholder="Value"
                  />
                )}
                {condition.kind === "numeric" && (
                  <input
                    className="settings-select"
                    type="number"
                    step={condition.field === "duration_seconds" ? "any" : 1}
                    value={condition.value}
                    onChange={(event) =>
                      updateCondition(index, {
                        ...condition,
                        value: Number(event.target.value),
                      })
                    }
                  />
                )}
                {condition.kind === "exact" && (
                  <select
                    className="settings-select"
                    value={condition.value ? "yes" : "no"}
                    onChange={(event) =>
                      updateCondition(index, {
                        ...condition,
                        value: event.target.value === "yes",
                      })
                    }
                  >
                    <option value="yes">Yes</option>
                    <option value="no">No</option>
                  </select>
                )}
              </SelectField>

              <button
                type="button"
                className="dynamic-rule-remove"
                onClick={() => removeCondition(index)}
                aria-label={`Remove rule ${index + 1}`}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
          {rules.conditions.length === 0 && (
            <p className="dynamic-rule-empty">
              Add at least one rule to define this playlist.
            </p>
          )}
        </div>

        <button
          type="button"
          className="settings-button secondary dynamic-rule-add"
          onClick={() =>
            setRules((current) => ({
              ...current,
              conditions: [...current.conditions, newDynamicCondition()],
            }))
          }
        >
          <Plus size={13} /> Add rule
        </button>

        <div className="dynamic-playlist-sort">
          <SelectField label="Sort by">
            <select
              className="settings-select"
              value={rules.sort.field}
              onChange={(event) =>
                setRules((current) => ({
                  ...current,
                  sort: {
                    ...current.sort,
                    field: event.target.value as DynamicSortField,
                  },
                }))
              }
            >
              {DYNAMIC_SORT_FIELDS.map((field) => (
                <option key={field.value} value={field.value}>
                  {field.label}
                </option>
              ))}
            </select>
          </SelectField>
          <SelectField label="Order">
            <select
              className="settings-select"
              value={rules.sort.direction}
              onChange={(event) =>
                setRules((current) => ({
                  ...current,
                  sort: {
                    ...current.sort,
                    direction:
                      event.target.value === "desc" ? "desc" : "asc",
                  },
                }))
              }
            >
              <option value="asc">Ascending</option>
              <option value="desc">Descending</option>
            </select>
          </SelectField>
          <SelectField label="Limit">
            <input
              className="settings-select"
              type="number"
              min={1}
              max={5000}
              placeholder="No limit"
              value={rules.limit ?? ""}
              onChange={(event) =>
                setRules((current) => ({
                  ...current,
                  limit: event.target.value
                    ? Number(event.target.value)
                    : null,
                }))
              }
            />
          </SelectField>
        </div>

        {error && (
          <p className="dynamic-playlist-error" role="alert">
            {error}
          </p>
        )}

        <div className="modal-actions">
          <button
            type="button"
            className="settings-button secondary"
            onClick={onCancel}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="settings-button primary"
            disabled={!canSave}
          >
            {busy ? "Saving…" : "Save smart playlist"}
          </button>
        </div>
      </form>
    </div>
  );
}
