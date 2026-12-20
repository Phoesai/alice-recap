package com.alicerecap.app;

import android.os.Bundle;

import com.alicerecap.app.plugins.AliceDevicePlugin;
import com.alicerecap.app.plugins.AliceDocumentsPlugin;
import com.alicerecap.app.plugins.AliceFFmpegPlugin;
import com.alicerecap.app.plugins.AliceShareIntentPlugin;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AliceDocumentsPlugin.class);
        registerPlugin(AliceFFmpegPlugin.class);
        registerPlugin(AliceShareIntentPlugin.class);
        registerPlugin(AliceDevicePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
