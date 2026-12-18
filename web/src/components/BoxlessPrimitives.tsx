import type { ReactNode } from 'react';
import { ChevronDownIcon, ChevronRightIcon } from './Icons';

export interface SettingSectionHeaderProps {
  title: string;
  description?: string;
  icon?: ReactNode;
  action?: ReactNode;
  id?: string;
  className?: string;
}

/**
 * Boxless section header with display typography, optional optically aligned icon,
 * and a subtle hairline bottom divider instead of nested card borders.
 */
export function SettingSectionHeader({
  title,
  description,
  icon,
  action,
  id,
  className = '',
}: SettingSectionHeaderProps) {
  return (
    <div
      className={`flex items-start justify-between gap-3 border-b border-[color:var(--jk-hairline)] pb-3 ${className}`}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        {icon ? (
          <span
            aria-hidden="true"
            className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center text-[color:var(--jk-amber)] [&>svg]:h-4 [&>svg]:w-4"
          >
            {icon}
          </span>
        ) : null}
        <div className="min-w-0">
          <h3 id={id} className="jk-font-display text-base font-semibold tracking-tight text-zinc-100">
            {title}
          </h3>
          {description ? <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">{description}</p> : null}
        </div>
      </div>
      {action ? <div className="inline-flex shrink-0 items-center gap-2">{action}</div> : null}
    </div>
  );
}

export type StatusPillVariant = 'neutral' | 'amber' | 'emerald' | 'emerald-solid' | 'danger' | 'live';

export interface StatusPillProps {
  children: ReactNode;
  icon?: ReactNode;
  variant?: StatusPillVariant;
  className?: string;
  testId?: string;
}

const STATUS_PILL_STYLES: Record<StatusPillVariant, string> = {
  neutral: 'border border-[color:var(--jk-hairline)] bg-white/[0.06] text-zinc-200',
  amber: 'bg-[color:var(--jk-amber)] text-[color:var(--jk-amber-ink)] font-semibold',
  emerald: 'border border-[color:var(--jk-emerald)]/30 bg-[color:var(--jk-emerald)]/15 text-emerald-300',
  'emerald-solid': 'bg-[color:var(--jk-emerald)] text-[color:var(--jk-vinyl)] font-semibold',
  danger: 'border border-red-500/35 bg-red-500/15 text-red-200',
  live: 'border border-[color:var(--jk-emerald)]/30 bg-[color:var(--jk-emerald)]/15 text-emerald-300',
};

/**
 * Compact status pill with strict optical vertical centering for SVG icons (`14px`).
 */
export function StatusPill({ children, icon, variant = 'neutral', className = '', testId }: StatusPillProps) {
  return (
    <span
      data-testid={testId}
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium leading-none whitespace-nowrap ${STATUS_PILL_STYLES[variant]} ${className}`}
    >
      {variant === 'live' ? (
        <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-[color:var(--jk-emerald)]" />
      ) : null}
      {icon ? (
        <span
          aria-hidden="true"
          className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center [&>svg]:h-3.5 [&>svg]:w-3.5"
        >
          {icon}
        </span>
      ) : null}
      <span>{children}</span>
    </span>
  );
}

export interface DisclosureRowProps {
  title: string;
  description?: string;
  icon?: ReactNode;
  value?: ReactNode;
  expanded?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  href?: string;
  target?: string;
  rel?: string;
  className?: string;
  testId?: string;
}

/**
 * Boxless interactive list/disclosure row with >=44x44px touch target, hairline divider,
 * and optically centered icon/value/chevron alignment.
 */
export function DisclosureRow({
  title,
  description,
  icon,
  value,
  expanded,
  onClick,
  disabled = false,
  href,
  target,
  rel,
  className = '',
  testId,
}: DisclosureRowProps) {
  const isExpandable = typeof expanded === 'boolean';
  const sharedClassName =
    `flex min-h-11 min-w-11 w-full items-center justify-between gap-3 border-b border-[color:var(--jk-hairline)] px-1 py-3 text-left transition-colors motion-reduce:transition-none hover:bg-white/[0.03] disabled:cursor-not-allowed disabled:opacity-50 ${className}`.trim();

  const content = (
    <>
      <span className="flex min-w-0 items-center gap-3">
        {icon ? (
          <span
            aria-hidden="true"
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center text-zinc-300 [&>svg]:h-4 [&>svg]:w-4"
          >
            {icon}
          </span>
        ) : null}
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium text-zinc-100">{title}</span>
          {description ? <span className="mt-0.5 block text-xs leading-snug text-zinc-400">{description}</span> : null}
        </span>
      </span>
      <span className="inline-flex shrink-0 items-center gap-2 leading-none">
        {value}
        <span aria-hidden="true" className="inline-flex h-4 w-4 shrink-0 items-center justify-center text-zinc-400">
          {isExpandable ? (
            <ChevronDownIcon
              className={`h-4 w-4 transition-transform duration-200 motion-reduce:transition-none ${expanded ? 'rotate-180' : ''}`}
            />
          ) : (
            <ChevronRightIcon className="h-4 w-4" />
          )}
        </span>
      </span>
    </>
  );

  if (href) {
    return (
      <a data-testid={testId} href={href} target={target} rel={rel} className={sharedClassName}>
        {content}
      </a>
    );
  }

  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      disabled={disabled}
      aria-expanded={isExpandable ? expanded : undefined}
      className={sharedClassName}
    >
      {content}
    </button>
  );
}

export interface SegmentedPillOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
  badge?: string | number;
  disabled?: boolean;
}

export interface SegmentedPillsProps<T extends string> {
  options: ReadonlyArray<SegmentedPillOption<T>>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  variant?: 'amber' | 'glass';
  role?: 'tablist' | 'group';
  className?: string;
}

/**
 * Accessible segmented pill bar with >=44x44px touch targets and optically aligned SVG icons.
 */
export function SegmentedPills<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  variant = 'amber',
  role = 'group',
  className = '',
}: SegmentedPillsProps<T>) {
  const isTablist = role === 'tablist';

  return (
    <div
      role={role}
      aria-label={ariaLabel}
      className={`inline-flex flex-wrap items-center gap-1 rounded-full border border-[color:var(--jk-hairline)] bg-white/[0.04] p-1 ${className}`}
    >
      {options.map((option) => {
        const active = option.value === value;
        const activeClass =
          variant === 'amber'
            ? 'bg-[color:var(--jk-amber)] text-[color:var(--jk-amber-ink)] font-semibold'
            : 'bg-white/15 text-white font-semibold';

        return (
          <button
            key={option.value}
            type="button"
            role={isTablist ? 'tab' : undefined}
            aria-selected={isTablist ? active : undefined}
            aria-pressed={isTablist ? undefined : active}
            disabled={option.disabled}
            onClick={() => onChange(option.value)}
            className={`inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full px-3.5 py-2 text-xs leading-none whitespace-nowrap transition-colors motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-45 ${
              active ? activeClass : 'font-medium text-zinc-300 hover:bg-white/[0.06] hover:text-white'
            }`}
          >
            {option.icon ? (
              <span
                aria-hidden="true"
                className="inline-flex h-4 w-4 shrink-0 items-center justify-center [&>svg]:h-4 [&>svg]:w-4"
              >
                {option.icon}
              </span>
            ) : null}
            <span>{option.label}</span>
            {option.badge !== undefined ? (
              <span
                className={`jk-font-mono inline-flex items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] leading-none ${
                  active ? 'bg-black/15 text-current' : 'bg-white/10 text-zinc-200'
                }`}
              >
                {option.badge}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
