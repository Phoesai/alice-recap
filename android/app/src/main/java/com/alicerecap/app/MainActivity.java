package com.alicerecap.app;

import android.os.Bundle;

import com.alicerecap.app.plugins.AliceDocumentsPlugin;
import com.alicerecap.app.plugins.AliceFFmpegPlugin;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AliceDocumentsPlugin.class);
        registerPlugin(AliceFFmpegPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
