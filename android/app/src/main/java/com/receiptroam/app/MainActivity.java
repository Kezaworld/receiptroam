package com.receiptroam.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ReceiptRoamOCRPlugin.class);
        registerPlugin(ReceiptRoamStoreKitPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
