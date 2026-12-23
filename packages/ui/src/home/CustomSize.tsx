// The Home screen's custom size card (docs/ui/home-screen.md section 5).
import { useId, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { HOME } from '../document/strings';
import { CUSTOM_ARTBOARD_NAME, CUSTOM_DEFAULTS, parseSize, type ArtboardSpec, type SizeProblem } from './presets';

type Side = 'width' | 'height';
const SIDES: readonly Side[] = ['width', 'height'];

interface Field {
  readonly text: string;
  readonly problem: SizeProblem | null;
}

const initial = (side: Side): Field => ({ text: CUSTOM_DEFAULTS[side], problem: null });

export interface CustomSizeProps {
  busy: boolean;
  /** A valid size was submitted. Called synchronously from the submit, which keeps its user activation. */
  onCreate(spec: ArtboardSpec): void;
}

export function CustomSize({ busy, onCreate }: CustomSizeProps) {
  const titleId = useId();
  const errorId = useId();
  const [fields, setFields] = useState<Record<Side, Field>>(() => ({
    width: initial('width'),
    height: initial('height'),
  }));
  const inputs = useRef<Record<Side, HTMLInputElement | null>>({ width: null, height: null });
  /** Typed in since it was last validated: leaving it validates it. */
  const changed = useRef<Record<Side, boolean>>({ width: false, height: false });
  /** The press that focused a field must not undo the selection of its value when it is let go. */
  const keepSelection = useRef(false);

  const set = (side: Side, field: Field): void => setFields((all) => ({ ...all, [side]: field }));

  const change = (side: Side, text: string): void => {
    changed.current[side] = true;
    // Typing clears an error once the value is valid, and never adds one.
    setFields((all) => ({
      ...all,
      [side]: { text, problem: parseSize(text).problem === null ? null : all[side].problem },
    }));
  };

  const validate = (side: Side): void => {
    if (changed.current[side]) {
      changed.current[side] = false;
      set(side, { text: fields[side].text, problem: parseSize(fields[side].text).problem });
    }
  };

  const submit = (): void => {
    if (busy) {
      return;
    }
    const width = parseSize(fields.width.text);
    const height = parseSize(fields.height.text);
    changed.current = { width: false, height: false };
    setFields({
      width: { text: fields.width.text, problem: width.problem },
      height: { text: fields.height.text, problem: height.problem },
    });
    if (width.value !== null && height.value !== null) {
      onCreate({ name: CUSTOM_ARTBOARD_NAME, width: width.value, height: height.value });
      return;
    }
    const first = inputs.current[width.value === null ? 'width' : 'height'];
    first?.focus();
    first?.select(); // also when it already had the focus
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>, side: Side): void => {
    if (event.key !== 'Enter' && event.key !== 'Escape') {
      return;
    }
    if (event.nativeEvent.isComposing) {
      event.preventDefault();
    } else if (event.key === 'Enter') {
      if (event.repeat) {
        event.preventDefault(); // a held key creates one document
      }
    } else if (fields[side].text !== CUSTOM_DEFAULTS[side] || fields[side].problem !== null) {
      event.preventDefault(); // the first Escape restores the field; the next one closes Home
      changed.current[side] = false;
      set(side, initial(side));
    }
  };

  return (
    <div className="bp-home-custom-item">
      <form
        noValidate
        aria-labelledby={titleId}
        className="bp-home-custom"
        data-testid="home-custom"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <span id={titleId} className="bp-home-custom-title">
          {HOME.custom}
        </span>
        {SIDES.map((side) => (
          <label key={side} className="bp-home-custom-row">
            <span aria-hidden="true">{side === 'width' ? HOME.widthLetter : HOME.heightLetter}</span>
            <input
              ref={(element) => {
                inputs.current[side] = element;
              }}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              aria-label={HOME[side]}
              aria-invalid={fields[side].problem !== null || undefined}
              aria-describedby={fields[side].problem === null ? undefined : `${errorId}-${side}`}
              className="bp-home-custom-input"
              data-testid={`home-custom-${side}`}
              value={fields[side].text}
              onChange={(event) => change(side, event.target.value)}
              onFocus={(event: FocusEvent<HTMLInputElement>) => {
                event.target.select();
              }}
              onMouseDown={(event) => {
                keepSelection.current = document.activeElement !== event.currentTarget;
              }}
              onMouseUp={(event) => {
                if (keepSelection.current) {
                  keepSelection.current = false;
                  event.preventDefault();
                }
              }}
              onBlur={() => validate(side)}
              onKeyDown={(event) => onKeyDown(event, side)}
            />
          </label>
        ))}
        <button
          type="submit"
          aria-disabled={busy || undefined}
          className="bp-dialog-button bp-home-create"
          data-look="primary"
          data-testid="home-custom-create"
        >
          {HOME.create}
        </button>
      </form>
      {SIDES.map((side) => {
        const { problem } = fields[side];
        return (
          <p
            key={side}
            id={`${errorId}-${side}`}
            role="alert"
            className="bp-home-error"
            data-testid={`home-custom-${side}-error`}
          >
            {problem === null ? null : HOME.errors[side][problem]}
          </p>
        );
      })}
    </div>
  );
}
