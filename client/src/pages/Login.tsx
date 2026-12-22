import { useState } from 'react';
import { Banner, BlockStack, Card, TextField, Button } from '@shopify/polaris';
import api from '../apiClient';
import { PageHeading } from '../components/PageHeading';

export default function Login() {
	const [email, setEmail] = useState('');
	const [password, setPassword] = useState('');
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);

	async function onSubmit(e: React.FormEvent) {
		e.preventDefault();
		setError(null);
		setLoading(true);
		try {
			await api.post('/users/login', { email, password });
			window.location.href = '/agent';
		} catch (err: any) {
			setError(err?.response?.data?.message || 'Login failed');
		} finally {
			setLoading(false);
		}
	}

	return (
		<div className="login-page">
			<div className="login-panel">
				<Card padding="600">
					<PageHeading title="Sign in" description="Access the Refunds Portal with your work account." />
					<form onSubmit={onSubmit}>
						<BlockStack gap="400">
							{error && <Banner tone="critical">{error}</Banner>}
							<TextField label="Email" type="email" value={email} onChange={setEmail} autoComplete="username" requiredIndicator />
							<TextField label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password" requiredIndicator />
							<Button submit variant="primary" loading={loading} disabled={!email.trim() || !password} fullWidth>Sign in</Button>
						</BlockStack>
					</form>
				</Card>
			</div>
		</div>
	);
}

