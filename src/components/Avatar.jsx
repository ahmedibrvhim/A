import { useState } from 'react';
import { useAuth } from '../auth.jsx';
import Icon from './Icon.jsx';

export default function Avatar() {
  const { photo } = useAuth();
  const [failed, setFailed] = useState(null);

  return (
    <span className="avatar">
      {photo && photo !== failed ? (
        <img src={photo} alt="" referrerPolicy="no-referrer" onError={() => setFailed(photo)} />
      ) : (
        <Icon name="user" />
      )}
    </span>
  );
}
