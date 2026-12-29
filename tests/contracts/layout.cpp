#include "../../packages/contract/zm1.h"
#include <cassert>
static_assert(sizeof(zm1_record)==16 && sizeof(zm1_event)==16);
static_assert(ZM1_DRAW_LIMIT==4096);
int main(){
  unsigned cost=1;
  for(int i=0;i<11;++i) cost=1+cost+cost;
  assert(cost+1==ZM1_DRAW_LIMIT);
  assert(1+cost+cost>ZM1_DRAW_LIMIT);
  bool high=false;
  int edges=0;
  const int mv[]={-9000,1999,2000,1200,1001,1000,1600};
  for(int x:mv) {
    if(high ? x<=1000 : x>=2000){ high=!high; ++edges; }
  }
  assert(!high && edges==2);
}
