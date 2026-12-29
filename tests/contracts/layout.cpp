#include "../../packages/contract/zm1.h"
#include <cassert>
static_assert(sizeof(zm1_record)==16 && sizeof(zm1_event)==16);
int main(){
  bool high=false;
  int edges=0;
  const int mv[]={-9000,1999,2000,1200,1001,1000,1600};
  for(int x:mv) {
    if(high ? x<=1000 : x>=2000){ high=!high; ++edges; }
  }
  assert(!high && edges==2);
}
