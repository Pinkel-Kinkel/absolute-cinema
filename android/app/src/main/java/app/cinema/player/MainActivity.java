package app.cinema.player;

import android.os.Bundle;
import app.cinema.player.plugin.CinemaNativePlugin;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(CinemaNativePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
