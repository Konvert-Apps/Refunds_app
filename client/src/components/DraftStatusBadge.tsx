import { Badge } from '@shopify/polaris';

export function statusBadge(status: string | null) {
  switch (status) {
    case 'COMPLETED':
      return <Badge tone="success">Completed</Badge>;
    case 'INVOICE_SENT':
      return <Badge tone="info">Invoice sent</Badge>;
    case 'OPEN':
      return <Badge tone="attention">Open</Badge>;
    default:
      return <Badge>{status || 'Unknown'}</Badge>;
  }
}
