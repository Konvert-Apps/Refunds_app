import { useState } from 'react';
import { BlockStack, InlineStack, Box, Text, Badge, Button, SkeletonBodyText, Collapsible } from '@shopify/polaris';
import { ChevronDownIcon, ChevronUpIcon } from '@shopify/polaris-icons';
import { groupByDay, relativeTime, statusLabel } from './timelineUtils';
import type { TimelineEvent } from './timelineUtils';

function EventRow({
  event,
  index,
  expanded,
  onToggle,
}: {
  event: TimelineEvent;
  index: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const detailId = `timeline-detail-${event.id || index}`;
  const meta = [event.author || event.appTitle].filter(Boolean).join('');

  return (
    <Box paddingBlockStart="150" paddingBlockEnd="150">
      <InlineStack gap="300" wrap={false} blockAlign="start">
        {/* Dot sits above the rail behind it, so it needs its own stacking context. */}
        <div
          style={{
            position: 'relative',
            zIndex: 1,
            width: 9,
            height: 9,
            borderRadius: '50%',
            marginTop: 6,
            flexShrink: 0,
            backgroundColor: event.criticalAlert
              ? 'var(--p-color-bg-fill-critical)'
              : 'var(--p-color-bg-fill-tertiary)',
          }}
        />
        <div style={{ flex: 1, minWidth: 0 }}>
          <BlockStack gap="100">
            <Text as="p" variant="bodyMd">{event.text || statusLabel(event.action) || 'Event'}</Text>
            {event.secondaryText && (
              <Text as="p" variant="bodySm" tone="subdued">{event.secondaryText}</Text>
            )}
            <InlineStack gap="200" blockAlign="center">
              {meta && <Text as="span" variant="bodySm" tone="subdued">{meta}</Text>}
              {event.type === 'comment' && <Badge tone="info">Comment</Badge>}
              {event.criticalAlert && <Badge tone="critical">Critical</Badge>}
              {event.detailLines.length > 0 && (
                <Button
                  variant="tertiary"
                  size="micro"
                  icon={expanded ? ChevronUpIcon : ChevronDownIcon}
                  onClick={onToggle}
                  accessibilityLabel={expanded ? 'Hide details' : 'Show details'}
                />
              )}
            </InlineStack>
            {event.detailLines.length > 0 && (
              <Collapsible id={detailId} open={expanded}>
                <Box
                  padding="200"
                  background="bg-surface-secondary"
                  borderRadius="200"
                >
                  <BlockStack gap="050">
                    {event.detailLines.map((line, i) => (
                      <Text key={i} as="p" variant="bodySm" tone="subdued">{line}</Text>
                    ))}
                  </BlockStack>
                </Box>
              </Collapsible>
            )}
          </BlockStack>
        </div>
        <Text as="span" variant="bodySm" tone="subdued">{relativeTime(event.createdAt)}</Text>
      </InlineStack>
    </Box>
  );
}


/** Day-grouped, railed event list with a "Load more" button. */
export function TimelineList({
  events,
  loading,
  loadingMore,
  hasNextPage,
  onLoadMore,
  emptyText,
  showEmpty,
}: {
  events: TimelineEvent[];
  loading: boolean;
  loadingMore: boolean;
  hasNextPage: boolean;
  onLoadMore: () => void;
  emptyText: string;
  showEmpty: boolean;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const groups = groupByDay(events);

  return (
    <>
      {loading && <SkeletonBodyText lines={6} />}

      {!loading && showEmpty && events.length === 0 && (
        <Text as="p" tone="subdued">{emptyText}</Text>
      )}

      {!loading && events.length > 0 && (
        <BlockStack gap="400">
          {groups.map((group) => (
            <BlockStack key={group.label} gap="100">
              <Text as="h4" variant="headingSm" tone="subdued">{group.label}</Text>
              {/* The rail runs behind the dots of this day's events. */}
              <div style={{ position: 'relative' }}>
                <div
                  style={{
                    position: 'absolute',
                    left: 4,
                    top: 14,
                    bottom: 14,
                    width: 1,
                    backgroundColor: 'var(--p-color-border)',
                  }}
                />
                {group.events.map((event, index) => {
                  const key = event.id || `${group.label}-${index}`;
                  return (
                    <EventRow
                      key={key}
                      event={event}
                      index={index}
                      expanded={expanded[key] === true}
                      onToggle={() => setExpanded((prev) => ({ ...prev, [key]: !prev[key] }))}
                    />
                  );
                })}
              </div>
            </BlockStack>
          ))}

          {hasNextPage && (
            <Box paddingBlockStart="200">
              <Button onClick={onLoadMore} loading={loadingMore} fullWidth>
                Load more
              </Button>
            </Box>
          )}
        </BlockStack>
      )}
    </>
  );
}
