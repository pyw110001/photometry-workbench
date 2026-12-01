import { useId } from 'react'
import { ChevronDown } from 'lucide-react'

const formatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })

export function displayNumber(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return digits === 2 ? formatter.format(value) : value.toLocaleString('en-US', { maximumFractionDigits: digits })
}

interface BaseField {
  label: string
  id?: string
  value: string
  onChange?: (value: string) => void
  error?: string
  placeholder?: string
}

interface NumberFieldProps extends BaseField {
  unit?: string
  step?: number
  min?: number
  max?: number
}

export function NumberField({ label, id, value, onChange, unit, step = 1, min, max, error, placeholder }: NumberFieldProps) {
  const autoId = useId()
  const inputId = id ?? autoId
  return (
    <label className="field" htmlFor={inputId}>
      <span className="field-label" id={inputId + '-label'}>{label}</span>
      <span className="field-control">
        <span className={unit ? 'input-unit' : 'plain-input'}>
          <input id={inputId} type="number" value={value} step={step} min={min} max={max}
            placeholder={placeholder} readOnly={!onChange} onChange={event => onChange?.(event.target.value)}
            aria-labelledby={inputId + '-label'} aria-invalid={Boolean(error)} aria-describedby={error ? inputId + '-error' : undefined} />
          {unit && <span aria-hidden="true">{unit}</span>}
        </span>
        {error && <span className="field-error" id={inputId + '-error'}>{error}</span>}
      </span>
    </label>
  )
}

export function TextField({ label, id, value, onChange, error, placeholder, date }: BaseField & { date?: boolean }) {
  const autoId = useId()
  const inputId = id ?? autoId
  return (
    <label className="field" htmlFor={inputId}>
      <span className="field-label" id={inputId + '-label'}>{label}</span>
      <span className="field-control">
        <input id={inputId} type={date ? 'date' : 'text'} value={value} placeholder={placeholder}
          maxLength={date ? undefined : 90} readOnly={!onChange} onChange={event => onChange?.(event.target.value)}
          aria-labelledby={inputId + '-label'} aria-invalid={Boolean(error)} aria-describedby={error ? inputId + '-error' : undefined} />
        {error && <span className="field-error" id={inputId + '-error'}>{error}</span>}
      </span>
    </label>
  )
}

interface SelectFieldProps<T extends string> {
  label: string
  id?: string
  value: T
  options: ReadonlyArray<readonly [T, string]>
  onChange: (value: T) => void
}

export function SelectField<T extends string>({ label, id, value, options, onChange }: SelectFieldProps<T>) {
  const autoId = useId()
  const inputId = id ?? autoId
  return (
    <label className="field" htmlFor={inputId}>
      <span className="field-label" id={inputId + '-label'}>{label}</span>
      <span className="select-control">
        <select id={inputId} aria-labelledby={inputId + '-label'} value={value} onChange={event => onChange(event.target.value as T)}>
          {options.map(([option, name]) => <option key={option} value={option}>{name}</option>)}
        </select>
        <ChevronDown size={15} aria-hidden="true" />
      </span>
    </label>
  )
}
