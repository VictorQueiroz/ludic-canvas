import type { ComponentType, ReactNode } from 'react';
import { View } from './primitives.ts';
import type { ViewProps } from './runtime/types.ts';
import type { PickerProps } from './platform/editor-types.ts';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}
export interface SelectProps extends Omit<ViewProps, 'role' | 'onPress' | 'valueText' | 'children'> {
  label: string;
  /** The chosen option's value. One that no option has means that nothing is chosen. */
  value: string;
  onValueChange: (value: string) => void;
  /** Keep the same array while the options stay the same. */
  options: readonly SelectOption[];
  /** What the closed control shows. */
  children?: ReactNode | ((chosen: SelectOption | undefined) => ReactNode);
}

// Keep the picker behind View; the public renderer still has four host primitives.
const Picker = View as ComponentType<ViewProps & { picker: PickerProps }>;

/**
 * An unstyled choice among options. The canvas draws it closed, and a press opens the picker of the platform: a menu on
 * a desktop, a wheel or sheet on a phone. Hosts without one move to the next option instead.
 */
export function Select({ value, onValueChange, options, children, ...props }: SelectProps) {
  const index = options.findIndex((option) => option.value === value);
  const chosen = options[index];
  const next = () => {
    const after = [...options.slice(index + 1), ...options.slice(0, Math.max(0, index))].find(
      ({ disabled }) => !disabled,
    );
    if (after) onValueChange(after.value);
  };
  return (
    <Picker
      {...props}
      role="combobox"
      valueText={chosen?.label ?? ''}
      onPress={next}
      picker={{ value, options, onValueChange }}
    >
      {typeof children === 'function' ? children(chosen) : children}
    </Picker>
  );
}
