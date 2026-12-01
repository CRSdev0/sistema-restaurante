export function takeawayCounts(attentions) {
  const orders = attentions.filter((attention) => attention.kind === 'takeaway' && attention.active_item_count > 0);
  return {
    unpaid: orders.filter((attention) => attention.account.balance > 0 || attention.account.pendingPrices > 0).length,
    undelivered: orders.filter((attention) => attention.account.balance === 0 && attention.account.pendingPrices === 0 && (attention.account.refundsPending ?? 0) === 0).length,
  };
}
