import { Box, Typography } from '@mui/material';
import { useAuth } from './AuthContext';
import type { Capability } from './roles';

type Props = {
  children: React.ReactNode;
  /** Capability the page needs (see utils/roles.js on the server). */
  requires: Capability;
};

export default function AdminRoute({ children, requires }: Props) {
  const { can } = useAuth();

  if (!can(requires)) {
    return (
      <Box sx={{ p: 3 }}>
        <Typography variant="h6" gutterBottom>403 — Not allowed</Typography>
        <Typography variant="body2">You don't have permission to view this page.</Typography>
      </Box>
    );
  }
  return <>{children}</>;
}
