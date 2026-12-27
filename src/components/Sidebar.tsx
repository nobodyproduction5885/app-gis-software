import React from 'react';
import styled from 'styled-components';

const SidebarContainer = styled.div`
  width: 104px;
  min-width: 104px;
  background: #2a2a2a;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 20px 0;
  box-shadow: 2px 0 10px rgba(0, 0, 0, 0.3);
  z-index: 100;
`;

const SidebarButton = styled.button<{ $active: boolean }>`
  width: 88px;
  min-height: 58px;
  margin: 7px 0;
  background: ${(props) => (props.$active ? '#4a9eff' : '#3a3a3a')};
  border: none;
  border-radius: 12px;
  color: white;
  font-size: 12px;
  font-weight: 700;
  display: flex;
  flex-direction: column;
  gap: 3px;
  align-items: center;
  justify-content: center;
  transition: all 0.3s ease;
  cursor: pointer;

  &:focus-visible {
    outline: 3px solid #f2c14e;
    outline-offset: 2px;
  }

  &:hover {
    background: ${(props) => (props.$active ? '#5aafff' : '#4a4a4a')};
    transform: scale(1.05);
  }

  &:active {
    transform: scale(0.95);
  }
`;

const Logo = styled.div`
  width: 72px;
  height: 52px;
  background: linear-gradient(135deg, #4a9eff 0%, #2d7dd2 100%);
  border-radius: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  font-weight: bold;
  color: white;
  margin-bottom: 30px;
`;

const Spacer = styled.div`
  flex: 1;
`;

interface SidebarProps {
  activePanel: string;
  onPanelChange: (panel: string) => void;
}

const Sidebar: React.FC<SidebarProps> = ({ activePanel, onPanelChange }) => {
  const buttons = [
    { id: 'terrain', icon: '🏔️', title: 'Terrain' },
    { id: 'parcels', icon: '📐', title: 'Parcels' },
    { id: 'operational', icon: '🗺️', title: 'Operations' },
    { id: 'notes', icon: '📝', title: 'Land records' },
    { id: 'analytics', icon: '📊', title: 'Analytics' },
  ];

  return (
    <SidebarContainer>
      <Logo aria-label="Land Terrain Workspace">Land</Logo>
      {buttons.map((button) => (
        <SidebarButton
          key={button.id}
          $active={activePanel === button.id}
          onClick={() => onPanelChange(button.id)}
          title={button.title}
          aria-label={button.title}
        >
          <span aria-hidden="true">{button.icon}</span>
          <span>{button.title}</span>
        </SidebarButton>
      ))}
      <Spacer />
      <SidebarButton
        $active={false}
        onClick={() => onPanelChange('settings')}
        title="Settings"
        aria-label="Settings"
      >
        <span aria-hidden="true">⚙️</span>
        <span>Settings</span>
      </SidebarButton>
    </SidebarContainer>
  );
};

export default Sidebar;
