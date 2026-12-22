import { useState, useCallback, useMemo } from 'react';
import { Box, Popover, ActionList, Text, Icon, UnstyledButton } from '@shopify/polaris';
import { ChevronDownIcon } from '@shopify/polaris-icons';

interface Option {
  label: string;
  value: string;
}

interface CustomSelectProps {
  label?: string;
  accessibleLabel?: string;
  options: Option[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  fullWidth?: boolean;
}

export const CustomSelect = ({ 
  label, 
  accessibleLabel = label,
  options, 
  value, 
  onChange, 
  disabled, 
  placeholder = 'Select option',
  fullWidth = true
}: CustomSelectProps) => {
  const [active, setActive] = useState(false);

  const toggleActive = useCallback(() => setActive((prev) => !prev), []);

  const selectedOption = useMemo(() => 
    options.find(opt => opt.value === value), 
    [options, value]
  );

  const handleSelect = useCallback((newValue: string) => {
    onChange(newValue);
    setActive(false);
  }, [onChange]);

  const actionItems = useMemo(() => 
    options.map(opt => ({
      content: opt.label,
      onAction: () => handleSelect(opt.value),
      active: opt.value === value
    })),
    [options, value, handleSelect]
  );

  const activator = (
    <UnstyledButton 
      onClick={toggleActive} 
      disabled={disabled}
      className="portal-select-button"
      accessibilityLabel={accessibleLabel ? `${accessibleLabel}: ${selectedOption?.label || placeholder}` : undefined}
    >
      <div className="portal-select-value">
        <Text as="span" variant="bodyMd" tone={!selectedOption ? 'subdued' : undefined}>
          {selectedOption ? selectedOption.label : placeholder}
        </Text>
        <Icon source={ChevronDownIcon} tone="subdued" />
      </div>
    </UnstyledButton>
  );

  return (
    <div style={{ width: fullWidth ? '100%' : 'auto' }}>
      {label && (
        <Box paddingBlockEnd="100">
          <Text as="p" variant="bodySm" fontWeight="medium" tone="subdued">{label}</Text>
        </Box>
      )}
      <Popover
        active={active && !disabled}
        activator={activator}
        onClose={() => setActive(false)}
        fullWidth={fullWidth}
        autofocusTarget="none"
      >
        <ActionList items={actionItems} />
      </Popover>
    </div>
  );
};
