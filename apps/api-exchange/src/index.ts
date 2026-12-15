import 'dotenv/config';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { env } from './config/env.js';
import { tokensRoutes } from './routes/tokens.js';
import { liquidityRoutes } from './routes/liquidity.js';
import { pricesRoutes } from './routes/prices.js';
import { buyPxoRoutes } from './routes/buy-pxo.js';
import { sellPxoRoutes } from './routes/sell-pxo.js';
import { gasSubsidyRoutes } from './routes/gas-subsidy.js';
import { ordersRoutes } from './routes/orders.js';
import { pricingRulesRoutes } from './routes/admin/pricing-rules.js';
import { feeRangesRoutes } from './routes/admin/fee-ranges.js';
import { maturityTermsRoutes } from './routes/admin/maturity-terms.js';
import { investmentTypesRoutes } from './routes/admin/investment-types.js';
import { cdPayoutsRoutes } from './routes/admin/cd-payouts.js';
import { buyPxoMxnRoutes } from './routes/buy-pxo-mxn.js';
import { sellPxoMxnRoutes } from './routes/sell-pxo-mxn.js';
import { cdRoutes } from './routes/cd.js';
import { investmentsRoutes } from './routes/investments.js';
import { bitsoWebhookRoutes } from './routes/webhooks/bitso.js';
import { qaMockDepositRoutes } from './routes/qa/mock-deposit.js';
import { startDepositMatchingWorker } from './workers/deposit-matching-worker.js';
import { startCdMaturityWorker } from './workers/cd-maturity-worker.js';
import { registerGracefulShutdown } from '@pxo/shared/helpers';

const app = Fastify({ logger: true });

async function bootstrap() {
  await app.register(cors, {
    origin:
      env.ALLOWED_ORIGINS.length === 1 && env.ALLOWED_ORIGINS[0] === '*'
        ? true
        : env.ALLOWED_ORIGINS,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  });

  app.get('/health', async () => ({ status: 'ok', service: 'api-exchange' }));

  await app.register(tokensRoutes, { prefix: '/api/exchange' });
  await app.register(liquidityRoutes, { prefix: '/api/exchange' });
  await app.register(buyPxoRoutes, { prefix: '/api/exchange' });
  await app.register(sellPxoRoutes, { prefix: '/api/exchange' });
  await app.register(gasSubsidyRoutes, { prefix: '/api/exchange' });
  await app.register(ordersRoutes, { prefix: '/api/exchange' });
  await app.register(pricesRoutes, { prefix: '/api' });
  await app.register(pricingRulesRoutes, { prefix: '/api/admin' });
  await app.register(feeRangesRoutes, { prefix: '/api/admin' });
  await app.register(maturityTermsRoutes, { prefix: '/api/admin' });
  await app.register(investmentTypesRoutes, { prefix: '/api/admin' });
  await app.register(cdPayoutsRoutes, { prefix: '/api/admin' });

  // Fiat (MXN) on-ramp (SPEI via Bitso) + off-ramp (SPEI withdrawal via
  // Bitso). Conekta was removed 2026-07-12 due to chargeback risk on
  // irreversible stablecoin issuance.
  await app.register(buyPxoMxnRoutes, { prefix: '/api/exchange' });
  await app.register(sellPxoMxnRoutes, { prefix: '/api/exchange' });
  await app.register(bitsoWebhookRoutes, { prefix: '/api/exchange' });

  // Fixed-term PXO certificates (CD). The lock is a transfer to the treasury
  // plus a row in pxo_cetes_cd — the deployed token has no lock function.
  await app.register(cdRoutes, { prefix: '/api/exchange' });

  // The investments catalogue the Investments screen renders.
  await app.register(investmentsRoutes, { prefix: '/api/exchange' });

  // QA-only mock deposit tool. Route is NOT registered when the env flag
  // is off — the endpoint literally does not exist in production.
  if (env.MOCK_DEPOSITS_ENABLED) {
    await app.register(qaMockDepositRoutes, { prefix: '/api/exchange' });
    app.log.warn(
      'MOCK_DEPOSITS_ENABLED=true — /api/exchange/qa/mock-bitso-deposit is active. Ensure this is NOT production.',
    );
  }

  // Background reconciliation of inbound SPEI fundings against open deposit
  // intents. Fires immediately and then on a fixed interval.
  const depositWorker = startDepositMatchingWorker(app.log);

  // Daily sweep that marks due certificates as matured. Moves no money.
  const cdMaturityWorker = startCdMaturityWorker(app.log);

  await app.listen({ port: env.PORT, host: env.HOST });

  registerGracefulShutdown(app, {
    onShutdown: [() => depositWorker.stop(), () => cdMaturityWorker.stop()],
  });
}

bootstrap().catch((err) => {
  app.log.error(err);
  process.exit(1);
});
