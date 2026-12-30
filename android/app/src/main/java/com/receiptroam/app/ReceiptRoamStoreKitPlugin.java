package com.receiptroam.app;

import com.android.billingclient.api.AcknowledgePurchaseParams;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingFlowParams;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.PurchasesUpdatedListener;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.android.billingclient.api.QueryPurchasesParams;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Google Play Billing bridge for ReceiptRoam Premium (Android / Samsung).
 * Mirrors the iOS ReceiptRoamStoreKit plugin interface used by src/lib/storekit.ts:
 * purchase({productId}), restore(), getEntitlement() -> {active, productId}.
 *
 * Products (must be created in Play Console before purchase can succeed):
 *   com.receiptroam.app.monthly — $4.99/month, first month free (trial offer)
 *   com.receiptroam.app.yearly  — $49/year, first month free (trial offer)
 * The first subscription offer returned by Play is used, so the free-trial
 * offer must be the eligible/default offer configured in Play Console.
 *
 * UNTESTED on a real device until a debug APK runs on Clare's Samsung and
 * Play Console products exist. Entitlement = an owned, purchased subscription
 * from queryPurchasesAsync (includes free-trial subscriptions). Purchases are
 * acknowledged here; no server-side verification (same stance as iOS layer).
 */
@CapacitorPlugin(name = "ReceiptRoamStoreKit")
public class ReceiptRoamStoreKitPlugin extends Plugin implements PurchasesUpdatedListener {

    private BillingClient billingClient;
    private PluginCall pendingPurchaseCall;
    private String pendingProductId;

    private synchronized BillingClient client() {
        if (billingClient == null) {
            billingClient = BillingClient.newBuilder(getContext())
                    .setListener(this)
                    .enablePendingPurchases(
                            PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
                    .build();
        }
        return billingClient;
    }

    private interface ReadyAction {
        void run();
    }

    private void whenReady(PluginCall call, ReadyAction action) {
        BillingClient client = client();
        if (client.isReady()) {
            action.run();
            return;
        }
        client.startConnection(new BillingClientStateListener() {
            @Override
            public void onBillingSetupFinished(BillingResult result) {
                if (result.getResponseCode() == BillingClient.BillingResponseCode.OK) {
                    action.run();
                } else {
                    call.reject("Google Play Billing unavailable: " + result.getDebugMessage());
                }
            }

            @Override
            public void onBillingServiceDisconnected() {
                call.reject("Google Play Billing disconnected. Please try again.");
            }
        });
    }

    private JSObject result(boolean entitled, String productId) {
        JSObject ret = new JSObject();
        ret.put("active", entitled);
        ret.put("productId", productId);
        return ret;
    }

    private void acknowledgeIfNeeded(Purchase purchase) {
        if (purchase.getPurchaseState() == Purchase.PurchaseState.PURCHASED
                && !purchase.isAcknowledged()) {
            AcknowledgePurchaseParams params = AcknowledgePurchaseParams.newBuilder()
                    .setPurchaseToken(purchase.getPurchaseToken())
                    .build();
            client().acknowledgePurchase(params, billingResult -> { });
        }
    }

    /** First owned purchased subscription product id, or null. */
    private void queryEntitlement(PluginCall call) {
        QueryPurchasesParams params = QueryPurchasesParams.newBuilder()
                .setProductType(BillingClient.ProductType.SUBS)
                .build();
        client().queryPurchasesAsync(params, (billingResult, purchases) -> {
            if (billingResult.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                call.reject("Could not check Google Play purchases: "
                        + billingResult.getDebugMessage());
                return;
            }
            for (Purchase purchase : purchases) {
                if (purchase.getPurchaseState() == Purchase.PurchaseState.PURCHASED
                        && !purchase.getProducts().isEmpty()) {
                    acknowledgeIfNeeded(purchase);
                    call.resolve(result(true, purchase.getProducts().get(0)));
                    return;
                }
            }
            call.resolve(result(false, null));
        });
    }

    @PluginMethod
    public void getEntitlement(PluginCall call) {
        whenReady(call, () -> queryEntitlement(call));
    }

    @PluginMethod
    public void restore(PluginCall call) {
        // Play has no separate restore step: owned subscriptions are queried.
        whenReady(call, () -> queryEntitlement(call));
    }

    @PluginMethod
    public void purchase(PluginCall call) {
        String productId = call.getString("productId");
        if (productId == null || productId.isEmpty()) {
            call.reject("Missing productId.");
            return;
        }
        whenReady(call, () -> {
            List<QueryProductDetailsParams.Product> products = new ArrayList<>();
            products.add(QueryProductDetailsParams.Product.newBuilder()
                    .setProductId(productId)
                    .setProductType(BillingClient.ProductType.SUBS)
                    .build());
            QueryProductDetailsParams params = QueryProductDetailsParams.newBuilder()
                    .setProductList(products)
                    .build();
            client().queryProductDetailsAsync(params, (billingResult, productDetailsList) -> {
                if (billingResult.getResponseCode() != BillingClient.BillingResponseCode.OK
                        || productDetailsList.isEmpty()) {
                    call.reject("This plan is not available on Google Play yet. Nothing was charged.");
                    return;
                }
                ProductDetails details = productDetailsList.get(0);
                List<ProductDetails.SubscriptionOfferDetails> offers =
                        details.getSubscriptionOfferDetails();
                if (offers == null || offers.isEmpty()) {
                    call.reject("No subscription offer found on Google Play. Nothing was charged.");
                    return;
                }
                String offerToken = offers.get(0).getOfferToken();
                BillingFlowParams flowParams = BillingFlowParams.newBuilder()
                        .setProductDetailsParamsList(Collections.singletonList(
                                BillingFlowParams.ProductDetailsParams.newBuilder()
                                        .setProductDetails(details)
                                        .setOfferToken(offerToken)
                                        .build()))
                        .build();
                pendingPurchaseCall = call;
                pendingProductId = productId;
                BillingResult launchResult =
                        client().launchBillingFlow(getActivity(), flowParams);
                if (launchResult.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                    pendingPurchaseCall = null;
                    pendingProductId = null;
                    call.reject("Could not open Google Play checkout: "
                            + launchResult.getDebugMessage());
                }
            });
        });
    }

    @Override
    public void onPurchasesUpdated(BillingResult billingResult, List<Purchase> purchases) {
        PluginCall call = pendingPurchaseCall;
        String productId = pendingProductId;
        pendingPurchaseCall = null;
        pendingProductId = null;
        if (call == null) {
            return;
        }
        if (billingResult.getResponseCode() == BillingClient.BillingResponseCode.OK
                && purchases != null) {
            for (Purchase purchase : purchases) {
                if (purchase.getPurchaseState() == Purchase.PurchaseState.PURCHASED) {
                    acknowledgeIfNeeded(purchase);
                    String bought = purchase.getProducts().isEmpty()
                            ? productId : purchase.getProducts().get(0);
                    call.resolve(result(true, bought));
                    return;
                }
            }
            call.resolve(result(false, productId));
        } else if (billingResult.getResponseCode()
                == BillingClient.BillingResponseCode.USER_CANCELED) {
            call.resolve(result(false, productId));
        } else {
            call.reject("Google Play purchase failed: " + billingResult.getDebugMessage());
        }
    }
}
