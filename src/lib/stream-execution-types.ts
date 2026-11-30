/** Browser-safe live idea order ticket. Broker credentials never enter this contract. */
export type StreamExecutionAccount = {
  key: string;
  name: string;
  masked: string;
  environment: "live" | "demo";
  currency: string;
  riskPct: number;
  ownRisk: boolean;
};

export type StreamTradePreview = {
  token: string;
  expiresAt: string;
  account: StreamExecutionAccount;
  symbol: string;
  side: "buy" | "sell";
  orderType: "market" | "limit";
  entry: number;
  livePrice: number;
  stop: number;
  target: number;
  targetIndex: number;
  lots: number;
  riskPct: number;
  estimatedLoss: number;
  equity: number;
  actualRiskPct: number;
  limitPrice: number;
  feeCredits: 0;
  note: string;
};

export type StreamExecutionResult = {
  ok: boolean;
  status: "placed" | "pending" | "refused";
  message: string;
  orderId?: string | null;
  accountKey?: string;
  lots?: number;
};
