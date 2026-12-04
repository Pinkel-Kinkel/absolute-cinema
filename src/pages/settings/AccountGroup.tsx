import { AccountSection } from '../../components/AccountSection';
import { StremioAccount } from '../../components/StremioAccount';
import { SettingsCard } from './controls';

export function AccountGroup() {
  return (
    <>
      <SettingsCard className="set-card-padded">
        <AccountSection />
      </SettingsCard>
      <SettingsCard className="set-card-padded">
        <StremioAccount />
      </SettingsCard>
    </>
  );
}
