export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";

export type Profile = {
  diet: Diet;
  allergens: string[];
  city: string;
  budget: number;
};

export type Restaurant = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  rating: number;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
};

export type Dish = {
  id: string;
  restaurantId: string;
  name: string;
  vegType: string;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  allergensKnown: boolean;
  price: number;
  prepMinutes: number;
  rating: number;
};

export type CartItem = {
  id: string;
  cartId: string;
  dishId: string;
  quantity: number;
  unitPrice: number;
  dish: Dish;
};

export type Cart = {
  id: string;
  status: string;
  version: number;
  items: CartItem[];
  itemCount: number;
  subtotal: number;
  currency: string;
  moneyUnit: string;
} | null;

export type PreviewItem = {
  dishId: string;
  dishName: string;
  quantity: number;
  unitPrice: number;
  previousCartPrice: number;
  priceChanged: boolean;
  prepMinutes: number;
};

export type Preview = {
  restaurant: { id: string; name: string };
  items: PreviewItem[];
  subtotal: number;
  deliveryFee: number;
  platformFee: number;
  taxes: number;
  total: number;
  currency: string;
  moneyUnit: string;
  estimatedDeliveryMinutes: number;
  etaMethod?: string;
  taxMethod?: string;
  priceChanged?: boolean;
  confirmationToken: string;
  expiresInSeconds: number;
};

export type AgentApprovalStatus =
  | "PENDING"
  | "APPROVED"
  | "PROCESSING"
  | "CONSUMED"
  | "CANCELLED"
  | "EXPIRED"
  | "FAILED"
  | "RECONCILIATION_REQUIRED";

export type AgentApproval = {
  id: string;
  conversationId: string;
  status: AgentApprovalStatus;
  quotedTotal: number;
  cartId: string | null;
  cartVersion: number | null;
  orderId: string | null;
  expiresAt: string;
  approvedAt: string | null;
  consumedAt: string | null;
  cancelledAt: string | null;
  failedAt: string | null;
  reconciliationRequiredAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AgentToolEvent = {
  type: "tool_start" | "tool_complete";
  name: string;
  result?: unknown;
};

export type AgentChatResponse = {
  conversationId: string;
  answer: { text: string };
  events: AgentToolEvent[];
};

export type ChatMessage = {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  events?: AgentToolEvent[];
  timestamp: string;
  previewFromTool?: Preview | null;
  error?: boolean;
};

export type OrderStatus =
  | "placed"
  | "accepted"
  | "preparing"
  | "out_for_delivery"
  | "delivered"
  | "cancelled";

export type OrderItem = {
  id: string;
  orderId: string;
  dishId: string;
  dishNameSnapshot: string;
  quantity: number;
  unitPriceSnapshot: number;
};

export type Order = {
  id: string;
  userId: string;
  restaurantId: string;
  status: OrderStatus | string;
  subtotal: number;
  deliveryFee: number;
  platformFee: number;
  taxes: number;
  total: number;
  deliveryAddress: string;
  estimatedDeliveryTime: number;
  createdAt: string;
  restaurant?: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
  };
  items: OrderItem[];
};
