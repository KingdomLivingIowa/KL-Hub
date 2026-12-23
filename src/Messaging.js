import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from './supabaseClient';
import { useUser } from './UserContext';
import { useIsMobile } from './useIsMobile';

function Messaging() {
  const { user } = useUser();
  const isMobile = useIsMobile();
  const [myUserId, setMyUserId] = useState(user?.id || null);
  const [myFullName, setMyFullName] = useState('');

  useEffect(() => {
    supabase.auth.getSession().then(async ({ data }) => {
      if (data?.session?.user?.id) {
        setMyUserId(data.session.user.id);
        const { data: profile } = await supabase
          .from('user_profiles')
          .select('full_name')
          .eq('id', data.session.user.id)
          .maybeSingle();
        if (profile?.full_name) setMyFullName(profile.full_name);
      }
    });
  }, []);

  const [conversations, setConversations] = useState([]);
  const [selectedConv, setSelectedConv] = useState(null);
  const [messages, setMessages] = useState([]);
  const [newMessage, setNewMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [loadingConvs, setLoadingConvs] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [unreadCounts, setUnreadCounts] = useState({});
  const [staffList, setStaffList] = useState([]);
  const [dmNames, setDmNames] = useState({});
  const [memberProfiles, setMemberProfiles] = useState({});

  // New chat modal
  const [showNewChat, setShowNewChat] = useState(false);
  const [selectedMembers, setSelectedMembers] = useState([]);
  const [groupChatName, setGroupChatName] = useState('');
  const [creatingChat, setCreatingChat] = useState(false);
  const [contactSearch, setContactSearch] = useState('');

  // Mentions
  const [mentionQuery, setMentionQuery] = useState('');
  const [showMentionPicker, setShowMentionPicker] = useState(false);
  const [convMembers, setConvMembers] = useState([]);
  const [showMembers, setShowMembers] = useState(false);

  // (message delete removed)

  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);
  const subscriptionRef = useRef(null);

  const [clientList, setClientList] = useState([]);

  const fetchStaff = useCallback(async () => {
    const { data } = await supabase
      .from('user_profiles')
      .select('id, full_name, email, role')
      .order('full_name');
    setStaffList(data || []);
    const map = {};
    (data || []).forEach(s => { map[s.id] = s; });

    // Load clients with portal accounts
    const { data: clientData } = await supabase
      .from('clients')
      .select('id, full_name, email, auth_user_id, house_id, houses(name)')
      .not('auth_user_id', 'is', null)
      .eq('status', 'Active');
    (clientData || []).forEach(c => {
      if (c.auth_user_id) map[c.auth_user_id] = { full_name: c.full_name, email: c.email, role: 'resident' };
    });

    setClientList((clientData || []).map(c => ({
      id: c.auth_user_id,
      full_name: c.full_name,
      email: c.email,
      role: 'resident',
      house_name: c.houses?.name || null,
    })));
    setMemberProfiles(map);
  }, []);

  const fetchConversations = useCallback(async () => {
    if (!user?.id) return;
    setLoadingConvs(true);

    // Preset group chat membership is managed exclusively via User Management

    // Get all memberships
    const { data: memberships } = await supabase
      .from('conversation_members')
      .select('conversation_id, last_read_at')
      .eq('user_id', user.id);

    if (!memberships || memberships.length === 0) {
      setConversations([]);
      setLoadingConvs(false);
      return;
    }

    const convIds = memberships.map(m => m.conversation_id);
    const lastReadMap = {};
    memberships.forEach(m => { lastReadMap[m.conversation_id] = m.last_read_at; });

    const { data: convs } = await supabase
      .from('conversations')
      .select('*')
      .in('id', convIds);

    // For DMs and custom groups, resolve display names
    const dmNameMap = { ...dmNames };
    for (const conv of (convs || [])) {
      if (conv.type === 'direct') {
        const { data: members } = await supabase
          .from('conversation_members')
          .select('user_id')
          .eq('conversation_id', conv.id);
        const otherId = (members || []).find(m => m.user_id !== user.id)?.user_id;
        if (otherId) {
          // user_profiles is the STAFF table — a DM from a resident's
          // auth_user_id will never match here, which is why this always
          // fell back to the literal "Staff" for any client-initiated DM.
          // Check clients too before giving up.
          const { data: staffProfile } = await supabase
            .from('user_profiles')
            .select('full_name, email')
            .eq('id', otherId)
            .maybeSingle();
          if (staffProfile?.full_name || staffProfile?.email) {
            dmNameMap[conv.id] = staffProfile.full_name || staffProfile.email;
          } else {
            const { data: clientProfile } = await supabase
              .from('clients')
              .select('full_name, email')
              .eq('auth_user_id', otherId)
              .maybeSingle();
            dmNameMap[conv.id] = clientProfile?.full_name || clientProfile?.email || 'Member';
          }
        }
      }
    }
    setDmNames(dmNameMap);

    // Fetch last message + unread count
    const convsWithMeta = await Promise.all((convs || []).map(async (conv) => {
      const { data: lastMsgs } = await supabase
        .from('messages')
        .select('body, created_at, sender_id')
        .eq('conversation_id', conv.id)
        .order('created_at', { ascending: false })
        .limit(1);

      const lastRead = lastReadMap[conv.id];
      const { count: unreadCount } = await supabase
        .from('messages')
        .select('id', { count: 'exact', head: true })
        .eq('conversation_id', conv.id)
        .neq('sender_id', user.id)
        .gt('created_at', lastRead || '1970-01-01');

      return { ...conv, lastMessage: lastMsgs?.[0] || null, unread: unreadCount || 0 };
    }));

    // Sort: preset groups first, then custom groups, then DMs (house chats now live in Houses tab)
    const presetNames = ["Management", "Men's Move In/Out", "Women's Move In/Out"];
    const presetGroups = convsWithMeta.filter(c => c.type === 'group' && presetNames.includes(c.name))
      .sort((a, b) => presetNames.indexOf(a.name) - presetNames.indexOf(b.name));
    const customGroups = convsWithMeta.filter(c => c.type === 'group' && !presetNames.includes(c.name) && c.house_id == null)
      .sort((a, b) => a.name?.localeCompare(b.name || '') || 0);
    const dms = convsWithMeta.filter(c => c.type === 'direct')
      .sort((a, b) => new Date(b.lastMessage?.created_at || b.created_at) - new Date(a.lastMessage?.created_at || a.created_at));

    const sorted = [...presetGroups, ...customGroups, ...dms];

    const unread = {};
    convsWithMeta.forEach(c => { unread[c.id] = c.unread; });
    setUnreadCounts(unread);
    setConversations(sorted);
    setLoadingConvs(false);
    setSelectedConv(prev => prev || sorted[0] || null);
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const fetchMessages = useCallback(async (convId) => {
    setLoadingMessages(true);
    const { data } = await supabase
      .from('messages')
      .select('*')
      .eq('conversation_id', convId)
      .order('created_at', { ascending: true });
    setMessages(data || []);
    setLoadingMessages(false);

    await supabase.from('conversation_members')
      .update({ last_read_at: new Date().toISOString() })
      .eq('conversation_id', convId)
      .eq('user_id', user.id);

    setUnreadCounts(prev => ({ ...prev, [convId]: 0 }));

    // Load members for @mentions
    const { data: memberRows } = await supabase
      .from('conversation_members')
      .select('user_id')
      .eq('conversation_id', convId);
    const memberIds = (memberRows || []).map(m => m.user_id).filter(id => id !== user.id);
    const members = memberIds.map(id => memberProfiles[id]).filter(Boolean);
    setConvMembers(members);
  }, [user?.id, memberProfiles]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { fetchStaff(); }, [fetchStaff]);
  useEffect(() => { fetchConversations(); }, [fetchConversations]);

  useEffect(() => {
    const channel = supabase.channel('messaging_list_unread')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' },
        () => { fetchConversations(); })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [fetchConversations]);

  useEffect(() => {
    if (selectedConv) {
      fetchMessages(selectedConv.id);
      setTimeout(() => inputRef.current?.focus(), 100);
    }
    setShowMembers(false);
  }, [selectedConv?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Real-time for selected conversation
  useEffect(() => {
    if (!selectedConv) return;
    if (subscriptionRef.current) supabase.removeChannel(subscriptionRef.current);

    const channel = supabase
      .channel(`messages:${selectedConv.id}`)
      .on('postgres_changes', {
        event: 'INSERT', schema: 'public', table: 'messages',
        filter: `conversation_id=eq.${selectedConv.id}`,
      }, (payload) => {
        setMessages(prev => [...prev, payload.new]);
        setConversations(prev => prev.map(c =>
          c.id === selectedConv.id ? { ...c, lastMessage: payload.new } : c
        ));
        supabase.from('conversation_members')
          .update({ last_read_at: new Date().toISOString() })
          .eq('conversation_id', selectedConv.id)
          .eq('user_id', user.id);
      })
      .subscribe();

    subscriptionRef.current = channel;
    return () => { supabase.removeChannel(channel); };
  }, [selectedConv?.id, user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleMessageChange = (e) => {
    const val = e.target.value;
    setNewMessage(val);
    // Detect @mention trigger
    const atMatch = val.match(/@(\w*)$/);
    if (atMatch) {
      setMentionQuery(atMatch[1].toLowerCase());
      setShowMentionPicker(true);
    } else {
      setShowMentionPicker(false);
      setMentionQuery('');
    }
  };

  const insertMention = (member) => {
    // Replace the trailing @query with @FullName
    const updated = newMessage.replace(/@(\w*)$/, `@${member.full_name} `);
    setNewMessage(updated);
    setShowMentionPicker(false);
    setMentionQuery('');
    inputRef.current?.focus();
  };

  const sendMessage = async () => {
    if (!newMessage.trim() || !selectedConv || sending) return;
    setSending(true);
    const body = newMessage.trim();
    setNewMessage('');
    setShowMentionPicker(false);
    const { error } = await supabase.from('messages').insert([{
      conversation_id: selectedConv.id,
      sender_id: myUserId,
      body,
    }]);
    if (error) { alert('Error sending: ' + error.message); setNewMessage(body); setSending(false); return; }

    // Parse @mentions and send in-app notifications
    const mentionMatches = [...body.matchAll(/@([\w ]+?)(?=\s|$|@)/g)];
    for (const match of mentionMatches) {
      const mentionedName = match[1].trim().toLowerCase();
      const mentioned = convMembers.find(m => m.full_name?.toLowerCase() === mentionedName);
      if (mentioned) {
        // Find their user_id from memberProfiles
        const mentionedUserId = Object.entries(memberProfiles).find(([, p]) => p.full_name?.toLowerCase() === mentionedName)?.[0];
        if (mentionedUserId) {
          const myProfile = memberProfiles[user.id];
          const myName = myProfile?.full_name || myProfile?.email || 'Someone';
          await supabase.from('notifications').insert([{
            user_id: mentionedUserId,
            type: 'mention',
            message: `${myName} mentioned you in ${selectedConv.name || 'a chat'}: "${body.slice(0, 80)}${body.length > 80 ? '…' : ''}"`,
            read: false,
          }]);
        }
      }
    }
    setSending(false);
  };

  const deleteConversation = async (conv, e) => {
    e.stopPropagation();
    const isPreset = ["Management", "Men's Move In/Out", "Women's Move In/Out"].includes(conv.name);
    const isDM = conv.type === 'direct';
    const confirmMsg = isPreset
      ? 'Leave this group chat? You will stop receiving messages from it.'
      : isDM
      ? 'Delete this conversation? This cannot be undone.'
      : 'Delete this group chat and all its messages? This cannot be undone.';
    if (!window.confirm(confirmMsg)) return;

    if (isPreset) {
      // Just remove self from membership (leave)
      await supabase.from('conversation_members').delete().eq('conversation_id', conv.id).eq('user_id', myUserId);
    } else {
      // Delete messages then members then conversation
      await supabase.from('messages').delete().eq('conversation_id', conv.id);
      await supabase.from('conversation_members').delete().eq('conversation_id', conv.id);
      await supabase.from('conversations').delete().eq('id', conv.id);
    }

    setConversations(prev => prev.filter(c => c.id !== conv.id));
    if (selectedConv?.id === conv.id) setSelectedConv(null);
  };

  const toggleMember = (staffMember) => {
    setSelectedMembers(prev =>
      prev.find(m => m.id === staffMember.id)
        ? prev.filter(m => m.id !== staffMember.id)
        : [...prev, staffMember]
    );
  };

  const createChat = async () => {
    if (selectedMembers.length === 0) { alert('Select at least one person.'); return; }
    setCreatingChat(true);

    const isDM = selectedMembers.length === 1;

    // For DMs, check if one already exists
    if (isDM) {
      const otherId = selectedMembers[0].id;
      const { data: myMemberships } = await supabase
        .from('conversation_members').select('conversation_id').eq('user_id', user.id);
      const { data: theirMemberships } = await supabase
        .from('conversation_members').select('conversation_id').eq('user_id', otherId);
      const myIds = new Set((myMemberships || []).map(m => m.conversation_id));
      const sharedIds = (theirMemberships || []).map(m => m.conversation_id).filter(id => myIds.has(id));

      for (const sharedId of sharedIds) {
        const { data: conv } = await supabase.from('conversations').select('*').eq('id', sharedId).eq('type', 'direct').maybeSingle();
        if (conv) {
          setSelectedConv(conv);
          setShowNewChat(false);
          setSelectedMembers([]);
          setGroupChatName('');
          setCreatingChat(false);
          return;
        }
      }
    }

    // For group chats, require a name
    if (!isDM && !groupChatName.trim()) {
      alert('Please enter a name for the group chat.');
      setCreatingChat(false);
      return;
    }

    // Create conversation
    const { data: newConv, error: convError } = await supabase
      .from('conversations')
      .insert([{
        type: isDM ? 'direct' : 'group',
        name: isDM ? null : groupChatName.trim(),
      }])
      .select()
      .single();

    if (convError || !newConv) {
      alert('Error creating conversation: ' + (convError?.message || 'Unknown'));
      setCreatingChat(false);
      return;
    }

    // Add all members including current user
    const allMemberIds = [user.id, ...selectedMembers.map(m => m.id)];
    const { error: memberError } = await supabase.from('conversation_members').insert(
      allMemberIds.map(uid => ({
        conversation_id: newConv.id,
        user_id: uid,
        last_read_at: new Date().toISOString(),
      }))
    );

    if (memberError) {
      alert('Error adding members: ' + memberError.message);
      setCreatingChat(false);
      return;
    }

    // Update DM name map
    if (isDM) {
      setDmNames(prev => ({ ...prev, [newConv.id]: selectedMembers[0].full_name || selectedMembers[0].email }));
    }

    setShowNewChat(false);
    setSelectedMembers([]);
    setGroupChatName('');
    setCreatingChat(false);
    await fetchConversations();
    setSelectedConv(newConv);
  };

  const getConvName = (conv) => {
    if (conv.type === 'group') return conv.name;
    return dmNames[conv.id] || 'Direct Message';
  };

  const getSenderName = (senderId) => {
    if (senderId === user.id) return 'You';
    const profile = memberProfiles[senderId];
    if (profile?.full_name) return profile.full_name;
    if (profile?.email) return profile.email;
    return profile?.role === 'resident' ? 'Resident' : 'Staff';
  };

  const ROLE_LABELS = {
    admin: 'Admin', upper_management: 'Upper Management', head_house_manager: 'Head House Manager',
    house_manager: 'House Manager', parole_officer: 'Parole Officer', kinship_director: 'Kinship Director', resident: 'Resident',
  };
  const roleLabel = (role) => ROLE_LABELS[role] || 'Staff';

  const formatTime = (d) => {
    const date = new Date(d);
    const now = new Date();
    const isToday = date.toDateString() === now.toDateString();
    if (isToday) return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  };

  const formatPreview = (conv) => {
    if (!conv.lastMessage) return 'No messages yet';
    const isMe = conv.lastMessage.sender_id === myUserId;
    const preview = (conv.lastMessage.body || '').length > 40
      ? conv.lastMessage.body.slice(0, 40) + '...'
      : conv.lastMessage.body || '';
    return isMe ? `You: ${preview}` : preview;
  };

  const totalUnread = Object.values(unreadCounts).reduce((sum, n) => sum + n, 0);
  const presetNames = ["Management", "Men's Move In/Out", "Women's Move In/Out"];
  const presetGroups = conversations.filter(c => c.type === 'group' && presetNames.includes(c.name));
  const customGroups = conversations.filter(c => c.type === 'group' && !presetNames.includes(c.name) && c.house_id == null);
  const directChats = conversations.filter(c => c.type === 'direct');

  return (
    <div style={ms.container}>
      {/* Sidebar */}
      <div style={isMobile ? { ...ms.sidebar, width: '100%', display: selectedConv ? 'none' : 'flex' } : ms.sidebar}>
        <div style={ms.sidebarHeader}>
          {totalUnread > 0 && <span style={ms.unreadBadge}>{totalUnread}</span>}
          <button onClick={() => { setShowNewChat(!showNewChat); setSelectedMembers([]); setGroupChatName(''); setContactSearch(''); }}
            style={{ background: showNewChat ? '#e4e4e8' : '#fee2e2', border: showNewChat ? '1px solid #b0b0b7' : '1px solid #b22222', color: showNewChat ? '#3f3f46' : '#b22222', padding: '6px 12px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer', fontWeight: '500', marginLeft: 'auto' }}>
            {showNewChat ? 'Cancel' : '+ New Chat'}
          </button>
        </div>

        {/* New chat creator */}
        {showNewChat && (
          <div style={ms.newChatPanel}>
            <p style={{ color: '#52525b', fontSize: '14px', margin: '0 0 8px 0' }}>Select people to message:</p>

            <input
              placeholder="Search by name..."
              value={contactSearch}
              onChange={e => setContactSearch(e.target.value)}
              style={{ ...ms.input, marginBottom: '8px', padding: '7px 12px', fontSize: '13px' }}
            />

            <div style={{ maxHeight: '260px', overflowY: 'auto', marginBottom: '10px' }}>
              {/* Staff */}
              <p style={{ color: '#71717a', fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.07em', padding: '4px 8px 2px', margin: 0 }}>Staff</p>
              {staffList.filter(s => s.id !== user.id && (!contactSearch.trim() || (s.full_name || s.email || '').toLowerCase().includes(contactSearch.toLowerCase()))).map(s => {
                const isSelected = selectedMembers.find(m => m.id === s.id);
                return (
                  <div key={s.id} onClick={() => toggleMember(s)}
                    style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '7px 8px', borderRadius: '8px', cursor: 'pointer', background: isSelected ? '#dcfce7' : 'transparent', marginBottom: '2px' }}
                    onMouseEnter={e => { if (!isSelected) e.currentTarget.style.background = '#c9c9cf'; }}
                    onMouseLeave={e => { if (!isSelected) e.currentTarget.style.background = isSelected ? '#dcfce7' : 'transparent'; }}>
                    <div style={{ width: '20px', height: '20px', borderRadius: '50%', border: `2px solid ${isSelected ? '#16a34a' : '#4b5563'}`, background: isSelected ? '#16a34a' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                      {isSelected && <span style={{ color: '#000', fontSize: '14px', fontWeight: '700' }}>✓</span>}
                    </div>
                    <div style={ms.avatar}>{initials(s.full_name || s.email)}</div>
                    <div>
                      <p style={{ color: '#18181b', fontSize: '14px', margin: 0 }}>{s.full_name || s.email}</p>
                      <p style={{ color: '#4b5563', fontSize: '13px', margin: 0 }}>{(s.role || '').replace(/_/g, ' ')}</p>
                    </div>
                  </div>
                );
              })}
              {/* Clients with portal accounts */}
              {clientList.length > 0 && (
                <>
                  <p style={{ color: '#71717a', fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.07em', padding: '8px 8px 2px', margin: 0 }}>Residents</p>
                  {clientList.filter(c => !contactSearch.trim() || (c.full_name || c.email || '').toLowerCase().includes(contactSearch.toLowerCase())).map(c => {
                    const isSelected = selectedMembers.find(m => m.id === c.id);
                    return (
                      <div key={c.id} onClick={() => toggleMember(c)}
                        style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '7px 8px', borderRadius: '8px', cursor: 'pointer', background: isSelected ? '#dcfce7' : 'transparent', marginBottom: '2px' }}
                        onMouseEnter={e => { if (!isSelected) e.currentTarget.style.background = '#c9c9cf'; }}
                        onMouseLeave={e => { if (!isSelected) e.currentTarget.style.background = isSelected ? '#dcfce7' : 'transparent'; }}>
                        <div style={{ width: '20px', height: '20px', borderRadius: '50%', border: `2px solid ${isSelected ? '#16a34a' : '#4b5563'}`, background: isSelected ? '#16a34a' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                          {isSelected && <span style={{ color: '#000', fontSize: '14px', fontWeight: '700' }}>✓</span>}
                        </div>
                        <div style={{ ...ms.avatar, background: '#f3e8ff', color: '#9333ea' }}>{initials(c.full_name || c.email)}</div>
                        <div>
                          <p style={{ color: '#18181b', fontSize: '14px', margin: 0 }}>{c.full_name || c.email}</p>
                          <p style={{ color: '#4b5563', fontSize: '13px', margin: 0 }}>{c.house_name ? `Resident · ${c.house_name}` : 'Resident'}</p>
                        </div>
                      </div>
                    );
                  })}
                </>
              )}
              {clientList.length === 0 && (
                <p style={{ color: '#71717a', fontSize: '13px', padding: '4px 8px', fontStyle: 'italic' }}>No residents with portal accounts yet.</p>
              )}
            </div>

            {/* Group name input — only show when 2+ people selected */}
            {selectedMembers.length > 1 && (
              <input
                value={groupChatName}
                onChange={e => setGroupChatName(e.target.value)}
                placeholder="Group chat name..."
                style={{ ...ms.input, marginBottom: '10px', padding: '8px 12px', fontSize: '14px' }}
              />
            )}

            {selectedMembers.length > 0 && (
              <div style={{ marginBottom: '8px' }}>
                <p style={{ color: '#16a34a', fontSize: '14px', margin: '0 0 6px 0' }}>
                  {selectedMembers.length === 1
                    ? `Direct message with ${selectedMembers[0].full_name || selectedMembers[0].email}`
                    : `Group chat with ${selectedMembers.length} people`}
                </p>
              </div>
            )}

            <button onClick={createChat} disabled={creatingChat || selectedMembers.length === 0}
              style={{ width: '100%', background: selectedMembers.length > 0 ? '#fee2e2' : '#e4e4e8', border: selectedMembers.length > 0 ? '1px solid #b22222' : '1px solid #c9c9cf', color: selectedMembers.length > 0 ? '#b22222' : '#52525b', padding: '8px', borderRadius: '8px', fontSize: '14px', cursor: selectedMembers.length > 0 ? 'pointer' : 'default', fontWeight: '600' }}>
              {creatingChat ? 'Creating...' : selectedMembers.length > 1 ? 'Create Group Chat' : 'Start Conversation'}
            </button>
          </div>
        )}

        {loadingConvs ? (
          <p style={{ color: '#4b5563', fontSize: '14px', padding: '12px 16px' }}>Loading...</p>
        ) : (
          <div style={{ overflowY: 'auto', flex: 1 }}>
            {/* Preset group chats */}
            {presetGroups.length > 0 && (
              <>
                <p style={ms.convSectionLabel}>Group Chats</p>
                {presetGroups.map(conv => (
                  <ConvItem key={conv.id}
                    selected={selectedConv?.id === conv.id}
                    onClick={() => setSelectedConv(conv)}
                    name={conv.name}
                    preview={formatPreview(conv)}
                    unread={unreadCounts[conv.id] || 0}
                    isGroup
                    onDelete={(e) => deleteConversation(conv, e)} />
                ))}
              </>
            )}

            {/* Custom group chats */}
            {customGroups.length > 0 && (
              <>
                <p style={ms.convSectionLabel}>Custom Groups</p>
                {customGroups.map(conv => (
                  <ConvItem key={conv.id}
                    selected={selectedConv?.id === conv.id}
                    onClick={() => setSelectedConv(conv)}
                    name={conv.name}
                    preview={formatPreview(conv)}
                    unread={unreadCounts[conv.id] || 0}
                    isGroup
                    onDelete={(e) => deleteConversation(conv, e)} />
                ))}
              </>
            )}

            {/* Direct messages */}
            {directChats.length > 0 && (
              <>
                <p style={ms.convSectionLabel}>Direct Messages</p>
                {directChats.map(conv => (
                  <ConvItem key={conv.id}
                    selected={selectedConv?.id === conv.id}
                    onClick={() => setSelectedConv(conv)}
                    name={getConvName(conv)}
                    preview={formatPreview(conv)}
                    unread={unreadCounts[conv.id] || 0}
                    isGroup={false}
                    onDelete={(e) => deleteConversation(conv, e)} />
                ))}
              </>
            )}

            {conversations.length === 0 && (
              <p style={{ color: '#52525b', fontSize: '14px', padding: '12px 16px' }}>No conversations yet.</p>
            )}
          </div>
        )}
      </div>

      {/* Chat area */}
      <div style={isMobile ? { ...ms.chatArea, width: '100%', display: selectedConv ? 'flex' : 'none' } : ms.chatArea}>
        {!selectedConv ? (
          <div style={ms.emptyState}>
            <p style={{ fontSize: '32px', margin: '0 0 12px 0' }}>💬</p>
            <p style={{ color: '#18181b', fontSize: '16px', fontWeight: '500', margin: '0 0 6px 0' }}>Select a conversation</p>
            <p style={{ color: '#52525b', fontSize: '14px', margin: 0 }}>Choose a group chat or start a new conversation</p>
          </div>
        ) : (
          <>
            <div style={{ ...ms.chatHeader, position: 'relative' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  {isMobile && (
                    <button onClick={() => setSelectedConv(null)} aria-label="Back to conversations"
                      style={{ background: 'transparent', border: 'none', color: '#2563eb', fontSize: '20px', cursor: 'pointer', padding: '0 4px 0 0', flexShrink: 0 }}>
                      ←
                    </button>
                  )}
                  <div style={{ ...ms.avatar, background: selectedConv.type === 'group' ? '#dbeafe' : '#f3e8ff', color: selectedConv.type === 'group' ? '#2563eb' : '#9333ea', fontSize: '14px' }}>
                    {selectedConv.type === 'group' ? '#' : initials(getConvName(selectedConv))}
                  </div>
                  <div>
                    <p style={{ color: '#18181b', fontSize: '15px', fontWeight: '600', margin: 0 }}>{getConvName(selectedConv)}</p>
                    <p style={{ color: '#52525b', fontSize: '14px', margin: 0 }}>{selectedConv.type === 'group' ? 'Group chat' : 'Direct message'}</p>
                  </div>
                </div>
                {selectedConv.type === 'group' && (
                  <button onClick={() => setShowMembers(s => !s)}
                    style={{ background: showMembers ? '#dbeafe' : '#f7f7f9', border: '1px solid #c9c9cf', color: '#2563eb', borderRadius: '8px', padding: '6px 12px', fontSize: '13px', fontWeight: '600', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    👥 {convMembers.length + 1} member{convMembers.length !== 0 ? 's' : ''}
                  </button>
                )}
              </div>
              {showMembers && selectedConv.type === 'group' && (
                <div style={{ position: 'absolute', top: '100%', right: '20px', marginTop: '6px', background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '10px', boxShadow: '0 8px 24px rgba(0,0,0,0.25)', padding: '10px 0', minWidth: '240px', maxHeight: '320px', overflowY: 'auto', zIndex: 50 }}>
                  <div style={{ padding: '2px 16px 8px', fontSize: '12px', fontWeight: '700', color: '#71717a', textTransform: 'uppercase', letterSpacing: '0.05em', borderBottom: '1px solid #f0f0f0', marginBottom: '4px' }}>
                    In this chat
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 16px' }}>
                    <span style={{ fontSize: '14px', color: '#18181b', fontWeight: '600' }}>You</span>
                  </div>
                  {convMembers.length === 0 ? (
                    <p style={{ padding: '6px 16px', fontSize: '13px', color: '#71717a' }}>No other members.</p>
                  ) : convMembers.map((m, i) => (
                    <div key={i} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', padding: '6px 16px' }}>
                      <span style={{ fontSize: '14px', color: '#18181b' }}>{m.full_name || m.email || 'Member'}</span>
                      <span style={{ fontSize: '12px', color: m.role === 'resident' ? '#9333ea' : '#2563eb', background: m.role === 'resident' ? '#f3e8ff' : '#dbeafe', borderRadius: '10px', padding: '2px 8px', whiteSpace: 'nowrap' }}>{roleLabel(m.role)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div style={ms.messages}>
              {loadingMessages ? (
                <p style={{ color: '#52525b', fontSize: '14px', textAlign: 'center', marginTop: '40px' }}>Loading messages...</p>
              ) : messages.length === 0 ? (
                <p style={{ color: '#52525b', fontSize: '14px', textAlign: 'center', marginTop: '40px' }}>No messages yet. Say hello! 👋</p>
              ) : (
                <>
                  {messages.map((msg, idx) => {
                    const isMe = msg.sender_id === myUserId;
                    const prevMsg = messages[idx - 1];
                    const showSender = !isMe && (!prevMsg || prevMsg.sender_id !== msg.sender_id);
                    const isGrouped = prevMsg && prevMsg.sender_id === msg.sender_id &&
                      new Date(msg.created_at) - new Date(prevMsg.created_at) < 60000;

                    const isMentionedInMsg = myFullName &&
                      msg.body?.toLowerCase().includes(`@${myFullName.toLowerCase()}`);

                    const renderBody = (body) => {
                      const parts = body.split(/(@[\w ]+)/g);
                      return parts.map((part, i) => {
                        if (!part.startsWith('@')) return part;
                        const isMine = myFullName && part.toLowerCase() === `@${myFullName.toLowerCase()}`;
                        return (
                          <span key={i} style={{
                            background: isMine ? 'rgba(251,191,36,0.35)' : 'transparent',
                            color: isMine ? '#ca8a04' : '#18181b',
                            borderRadius: '4px',
                            padding: '0 3px',
                            fontWeight: '700',
                          }}>{part}</span>
                        );
                      });
                    };

                    return (
                      <div key={msg.id}
                        style={{ marginBottom: isGrouped ? '2px' : '12px', display: 'flex', flexDirection: 'column', alignItems: isMe ? 'flex-end' : 'flex-start' }}
                        >
                        {showSender && (
                          <p style={{ color: '#52525b', fontSize: '14px', margin: '0 0 3px 8px' }}>{getSenderName(msg.sender_id)}</p>
                        )}
                        <div style={{
                          maxWidth: '70%',
                          background: isMentionedInMsg && !isMe ? '#ffedd5' : isMe ? '#fee2e2' : '#f7f7f9',
                          borderRadius: isMe ? '18px 18px 4px 18px' : '18px 18px 18px 4px',
                          padding: '9px 14px',
                          border: isMentionedInMsg && !isMe ? '1px solid #ca8a04' : isMe ? '1px solid #b22222' : '1px solid #c9c9cf',
                        }}>
                          {isMentionedInMsg && !isMe && (
                            <p style={{ color: '#ca8a04', fontSize: '11px', fontWeight: '700', margin: '0 0 4px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                              You were mentioned
                            </p>
                          )}
                          <p style={{ color: '#18181b', fontSize: '14px', margin: 0, lineHeight: '1.4', wordBreak: 'break-word' }}>{renderBody(msg.body)}</p>
                        </div>
                        {!isGrouped && (
                          <p style={{ color: '#4b5563', fontSize: '13px', margin: '2px 4px 0 4px' }}>{formatTime(msg.created_at)}</p>
                        )}
                      </div>
                    );
                  })}
                  <div ref={messagesEndRef} />
                </>
              )}
            </div>

            <div style={{ position: 'relative' }}>
              {/* Mention picker */}
              {showMentionPicker && (
                <div style={{ position: 'absolute', bottom: '100%', left: 20, right: 20, background: '#f7f7f9', border: '1px solid #b8b8bf', borderRadius: '10px', marginBottom: '6px', maxHeight: '180px', overflowY: 'auto', zIndex: 50, boxShadow: '0 -4px 16px rgba(0,0,0,0.4)' }}>
                  <p style={{ color: '#71717a', fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.06em', padding: '8px 12px 4px', margin: 0 }}>Mention someone</p>
                  {convMembers
                    .filter(m => !mentionQuery || m.full_name?.toLowerCase().includes(mentionQuery))
                    .map((m, i) => (
                      <div key={i} onClick={() => insertMention(m)}
                        style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 12px', cursor: 'pointer' }}
                        onMouseEnter={e => e.currentTarget.style.background = '#c9c9cf'}
                        onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                        <div style={ms.avatar}>{initials(m.full_name || m.email)}</div>
                        <span style={{ color: '#18181b', fontSize: '14px' }}>{m.full_name || m.email}</span>
                        <span style={{ color: '#71717a', fontSize: '13px' }}>{(m.role || '').replace(/_/g, ' ')}</span>
                      </div>
                    ))
                  }
                  {convMembers.filter(m => !mentionQuery || m.full_name?.toLowerCase().includes(mentionQuery)).length === 0 && (
                    <p style={{ color: '#71717a', fontSize: '13px', padding: '8px 12px' }}>No matches</p>
                  )}
                </div>
              )}
              <div style={ms.inputArea}>
                <input
                  ref={inputRef}
                  value={newMessage}
                  onChange={handleMessageChange}
                  onKeyDown={e => {
                    if (e.key === 'Escape') { setShowMentionPicker(false); return; }
                    if (e.key === 'Enter' && !e.shiftKey && !showMentionPicker) { e.preventDefault(); sendMessage(); }
                  }}
                  placeholder={`Message ${getConvName(selectedConv)}... (type @ to mention)`}
                  style={ms.input}
                />
                <button onClick={sendMessage} disabled={!newMessage.trim() || sending}
                  style={{ background: newMessage.trim() ? '#fee2e2' : '#e4e4e8', border: newMessage.trim() ? '1px solid #b22222' : '1px solid #c9c9cf', color: newMessage.trim() ? '#b22222' : '#52525b', padding: '10px 18px', borderRadius: '10px', fontSize: '14px', cursor: newMessage.trim() ? 'pointer' : 'default', fontWeight: '600' }}>
                  Send
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function ConvItem({ selected, onClick, name, preview, unread, isGroup, onDelete }) {
  const [hovered, setHovered] = useState(false);
  const avatarBg = isGroup ? '#dbeafe' : '#f3e8ff';
  const avatarColor = isGroup ? '#2563eb' : '#9333ea';
  return (
    <div onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 14px', background: selected ? '#f7f7f9' : hovered ? '#ffffff' : 'transparent', borderLeft: selected ? '3px solid #b22222' : '3px solid transparent', cursor: 'pointer', position: 'relative' }}>
      <div style={{ width: '38px', height: '38px', borderRadius: '50%', background: avatarBg, color: avatarColor, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: isGroup ? '14px' : '13px', fontWeight: '600', flexShrink: 0 }}>
        {isGroup ? '#' : initials(name)}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <p style={{ color: unread > 0 ? '#18181b' : '#52525b', fontSize: '14px', fontWeight: unread > 0 ? '600' : '400', margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</p>
          {unread > 0 && <span style={{ background: '#fee2e2', color: '#b22222', border: '1px solid #b22222', borderRadius: '10px', padding: '1px 6px', fontSize: '13px', fontWeight: '700', flexShrink: 0, marginLeft: '4px' }}>{unread}</span>}
        </div>
        <p style={{ color: '#52525b', fontSize: '14px', margin: '1px 0 0 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{preview}</p>
      </div>
      {hovered && onDelete && (
        <button onClick={onDelete}
          style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', background: 'transparent', border: '1px solid #b8b8bf', color: '#dc2626', borderRadius: '6px', padding: '2px 7px', fontSize: '13px', cursor: 'pointer', flexShrink: 0 }}>
          ×
        </button>
      )}
    </div>
  );
}

const initials = (name) => name ? name.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase() : '??';

const ms = {
  container: { display: 'flex', height: 'calc(100vh - 80px)', fontFamily: "'Inter', 'system-ui', sans-serif", overflow: 'hidden' },
  sidebar: { width: '280px', borderRight: '1px solid #c9c9cf', display: 'flex', flexDirection: 'column', flexShrink: 0, background: '#ffffff' },
  sidebarHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 14px', borderBottom: '1px solid #c9c9cf' },
  sidebarTitle: { color: '#18181b', fontSize: '16px', fontWeight: '700', margin: 0, display: 'flex', alignItems: 'center', gap: '8px' },
  unreadBadge: { background: '#fee2e2', color: '#b22222', border: '1px solid #b22222', borderRadius: '10px', padding: '2px 7px', fontSize: '14px', fontWeight: '700' },
  convSectionLabel: { color: '#52525b', fontSize: '13px', fontWeight: '600', textTransform: 'uppercase', letterSpacing: '0.08em', padding: '12px 14px 4px 14px', margin: 0 },
  newChatPanel: { padding: '12px 14px', borderBottom: '1px solid #c9c9cf', background: '#ffffff' },
  chatArea: { flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', background: '#ffffff' },
  chatHeader: { padding: '14px 20px', borderBottom: '1px solid #c9c9cf', background: '#ffffff', flexShrink: 0 },
  messages: { flex: 1, overflowY: 'auto', padding: '20px', display: 'flex', flexDirection: 'column' },
  inputArea: { display: 'flex', gap: '10px', padding: '14px 20px', borderTop: '1px solid #c9c9cf', background: '#ffffff', flexShrink: 0 },
  input: { flex: 1, background: '#f7f7f9', border: '1px solid #b8b8bf', borderRadius: '10px', padding: '10px 14px', color: '#18181b', fontSize: '14px', outline: 'none', width: '100%', boxSizing: 'border-box' },
  emptyState: { flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' },
  avatar: { width: '32px', height: '32px', borderRadius: '50%', background: '#dcfce7', color: '#16a34a', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '14px', fontWeight: '600', flexShrink: 0 },
};

export default Messaging;