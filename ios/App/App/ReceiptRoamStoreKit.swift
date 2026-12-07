// ReceiptRoamStoreKit — StoreKit 2 bridge for ReceiptRoam.
//
// STATUS: WRITTEN ON A LINUX VM — NOT YET COMPILED. This file has not been
// built with Xcode, not run on a Mac, and not tested on a real iPhone.
// MAC BUILD STEP (required): this file is wired into the App target in
// project.pbxproj (Dec 6, 2026) — confirm it appears in the App target's
// Compile Sources on the Mac. Also register the plugin class name "ReceiptRoamStoreKit"
// in capacitor.config.json packageClassList after every `npx cap sync ios`
// (sync otherwise wipes it).
//
// STILL TO DO before any App Store submission:
//   1. In App Store Connect, create the ReceiptRoam app record
//      (bundle ID com.receiptroam.app) and the two auto-renewable
//      subscriptions below, each with a "first month free" introductory
//      offer, and submit the subscriptions WITH the app (Apple Guideline
//      2.1(b) — subscriptions must be submitted with the app).
//   2. Enable the In-App Purchase capability on App ID com.receiptroam.app
//      in the Apple Developer portal, then regenerate the provisioning
//      profile so it includes the capability.
//   3. Build with Xcode 26 / iOS 26 SDK (Apple rule since 28 Apr 2026).
//   4. Test purchase + restore + entitlement on a real device / TestFlight
//      with a sandbox tester. Do NOT submit with this bridge untested.
//
// Products (must match App Store Connect exactly — see src/lib/storekit.ts):
//   com.receiptroam.app.monthly — $4.99/month, first month free
//   com.receiptroam.app.yearly  — $49/year,    first month free
// Business package ($9.99/user/month or $99/user/year) is a later update;
// it needs user accounts/seats, which v1 does not have. Do not add those
// product IDs here yet.
//
// JavaScript interface (src/lib/storekit.ts) — this bridge returns exactly:
//   purchase({ productId }) -> { active: Bool }
//   restore()               -> { active: Bool }
//   getEntitlement()        -> { active: Bool, productId: String or null }
//
// Design notes:
// - purchase() fetches the product, runs product.purchase(), and only calls
//   transaction.finish() after a VERIFIED transaction is returned.
//   Unverified transactions are never treated as entitled.
// - getEntitlement() / restore() use Transaction.currentEntitlements,
//   skipping revoked transactions and expired subscriptions. restore()
//   first calls AppStore.sync() so purchases made on another device are
//   picked up.
// - No receipt/JWS is sent to any server by this bridge. Server-side
//   receipt validation is a later decision, not done here.

import Foundation
import Capacitor
import StoreKit

@available(iOS 15.0, *)
@objc(ReceiptRoamStoreKit)
public class ReceiptRoamStoreKit: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ReceiptRoamStoreKit"
    public let jsName = "ReceiptRoamStoreKit"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "purchase", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restore", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getEntitlement", returnType: CAPPluginReturnPromise),
    ]

    private let productIds = ["com.receiptroam.app.monthly", "com.receiptroam.app.yearly"]

    @objc func purchase(_ call: CAPPluginCall) {
        guard let productId = call.getString("productId"), productIds.contains(productId) else {
            call.reject("Unknown product id")
            return
        }
        Task {
            do {
                let products = try await Product.products(for: [productId])
                guard let product = products.first else {
                    call.reject("Product not found in App Store Connect: \(productId)")
                    return
                }
                let result = try await product.purchase()
                switch result {
                case .success(let verification):
                    switch verification {
                    case .verified(let transaction):
                        await transaction.finish()
                        call.resolve(["active": true])
                    case .unverified:
                        call.resolve(["active": false])
                    }
                case .userCancelled:
                    call.resolve(["active": false])
                case .pending:
                    call.resolve(["active": false])
                @unknown default:
                    call.resolve(["active": false])
                }
            } catch {
                call.reject("StoreKit purchase failed", nil, error)
            }
        }
    }

    @objc func restore(_ call: CAPPluginCall) {
        Task {
            do {
                try await AppStore.sync()
                let entitlement = await self.currentEntitlement()
                call.resolve(["active": entitlement != nil])
            } catch {
                call.reject("StoreKit restore failed", nil, error)
            }
        }
    }

    @objc func getEntitlement(_ call: CAPPluginCall) {
        Task {
            let entitlement = await self.currentEntitlement()
            call.resolve(["active": entitlement != nil, "productId": entitlement ?? NSNull()])
        }
    }

    private func currentEntitlement() async -> String? {
        for await result in Transaction.currentEntitlements {
            switch result {
            case .verified(let transaction):
                guard productIds.contains(transaction.productID) else { continue }
                guard transaction.revocationDate == nil else { continue }
                if let expiry = transaction.expirationDate, expiry < Date() { continue }
                return transaction.productID
            case .unverified:
                continue
            }
        }
        return nil
    }
}
