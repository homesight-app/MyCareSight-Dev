import { getSession } from '@/lib/auth'
import ProfileTabs from '@/components/ProfileTabs'
import {personalProfileView} from '@/lib/personal-profile-view'

export default async function StaffProfilePage() {
  const session = await getSession()
  const profile = session!.profile

  return <ProfileTabs user={session!.user} profile={personalProfileView(profile)} />
}
